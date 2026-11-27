import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx, MutationCtx } from "../_generated/server";
import { r2, r2Configured } from "./r2";

// One interface for stored blobs, whatever holds them: Convex file storage, which every deployment has (self-hosted
// included), or an R2 bucket when R2_* is set (lib/r2.ts). The `blobs` table indexes both (blobs.ts), so each blob
// is read and deleted from where it was written even if the configuration changes later.

export type StoredBlob = {
  size: number;
  meta: Record<string, string>;
  contentType: string | null;
  bytes(): Promise<Uint8Array>;
  /** `length` bytes from `offset`, for byte-range answers, without reading the rest. */
  range(offset: number, length: number): Promise<Uint8Array>;
};

export type PutOptions = {
  contentType?: string;
  meta?: Record<string, string>;
  /** A Content-Disposition stored with the object (R2), for downloads read straight from the bucket. */
  disposition?: string;
  cacheControl?: string;
};

export type BlobStore = {
  put(key: string, body: Uint8Array, options?: PutOptions): Promise<void>;
  get(key: string): Promise<StoredBlob | null>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  /**
   * A URL the bytes can be read from directly: the Convex storage URL, or a presigned R2 GET that lasts
   * `expiresIn` seconds (15 minutes by default). Null when there's no such key.
   */
  url(key: string, options?: { expiresIn?: number }): Promise<string | null>;
};

const toBlob = (body: Uint8Array, type?: string) =>
  new Blob([body.slice().buffer as ArrayBuffer], { type: type ?? "application/octet-stream" });

/** Reads from a presigned R2 URL, optionally one byte range. */
async function fetchR2(key: string, range?: { offset: number; length: number }): Promise<Uint8Array> {
  const url = await r2().getUrl(key, { expiresIn: 300 });
  const response = await fetch(url, {
    headers: range ? { Range: `bytes=${range.offset}-${range.offset + range.length - 1}` } : {},
  });
  if (!response.ok) throw new Error(`Reading ${key} from R2 failed (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

export function blobStore(ctx: ActionCtx): BlobStore {
  return {
    async put(key, body, options = {}) {
      if (await ctx.runQuery(internal.blobs.find, { key })) return;
      const meta = options.meta ?? {};
      const contentType = options.contentType ?? "application/octet-stream";
      if (r2Configured()) {
        await r2().store(ctx, body, {
          key,
          type: contentType,
          ...(options.disposition ? { disposition: options.disposition } : {}),
          ...(options.cacheControl ? { cacheControl: options.cacheControl } : {}),
        });
        await ctx.runMutation(internal.blobs.record, {
          key,
          backend: "r2",
          size: body.byteLength,
          contentType,
          meta,
        });
        return;
      }
      const storageId = await ctx.storage.store(toBlob(body, contentType));
      await ctx.runMutation(internal.blobs.record, { key, storageId, size: body.byteLength, contentType, meta });
    },
    async get(key) {
      const found = await ctx.runQuery(internal.blobs.find, { key });
      if (!found) return null;
      const storageId = found.storageId;
      const fromStorage = async () => {
        const blob = storageId ? await ctx.storage.get(storageId) : null;
        if (!blob) throw new Error(`The blob ${key} is gone from storage.`);
        return blob;
      };
      return {
        size: found.size,
        meta: found.meta,
        contentType: found.contentType,
        async bytes() {
          if (found.backend === "r2") return fetchR2(key);
          return new Uint8Array(await (await fromStorage()).arrayBuffer());
        },
        async range(offset, length) {
          if (found.backend === "r2") return fetchR2(key, { offset, length });
          return new Uint8Array(await (await fromStorage()).slice(offset, offset + length).arrayBuffer());
        },
      };
    },
    async exists(key) {
      return (await ctx.runQuery(internal.blobs.find, { key })) !== null;
    },
    async delete(key) {
      await ctx.runMutation(internal.blobs.remove, { key });
    },
    async url(key, options = {}) {
      const found = await ctx.runQuery(internal.blobs.find, { key });
      if (!found) return null;
      if (found.backend === "r2") return r2().getUrl(key, { expiresIn: options.expiresIn ?? 900 });
      return found.storageId ? ctx.storage.getUrl(found.storageId) : null;
    },
  };
}

// ---- Uploads straight from the browser ----
// The browser asks for an upload target (a mutation), sends the bytes there itself, then asks Convex to take the
// upload in (an action), which checks what arrived before recording it under its key. Nothing reaches the Worker.

export type UploadTarget = {
  /** Where the browser sends the bytes: POST for Convex storage (it answers { storageId }), PUT for R2. */
  url: string;
  method: "POST" | "PUT";
  /** For R2, the key the object lands under, to hand back when finishing; null for Convex storage. */
  key: string | null;
};

/** An upload target for a blob that will be recorded under `key` (minted by the caller, never the browser). */
export async function uploadTarget(ctx: MutationCtx | ActionCtx, key: string): Promise<UploadTarget> {
  if (r2Configured()) {
    const { url } = await r2().generateUploadUrl(key);
    return { url, method: "PUT", key };
  }
  return { url: await ctx.storage.generateUploadUrl(), method: "POST", key: null };
}

/** What the browser sent: an upload it made to Convex storage, or the R2 key it put an object under. */
export type Upload = { storageId: Id<"_storage"> } | { key: string };

export type ReceivedUpload = {
  size: number;
  /** The Content-Type the browser sent the bytes with. */
  contentType: string;
  /** The first bytes, for checking the content is what the type claims. */
  head: Uint8Array;
  /** Records it under `key` (for R2, the key it was uploaded to). */
  keep(key: string, meta?: Record<string, string>): Promise<void>;
  /** Deletes it: refused, or recorded elsewhere. */
  discard(): Promise<void>;
};

const HEAD_BYTES = 64;

/** Looks at an upload the browser made, before it is recorded. Null when nothing arrived. */
export async function receiveUpload(ctx: ActionCtx, upload: Upload): Promise<ReceivedUpload | null> {
  if ("storageId" in upload) {
    const { storageId } = upload;
    const info = await ctx.runQuery(internal.blobs.storageInfo, { storageId });
    const blob = info ? await ctx.storage.get(storageId) : null;
    if (!info || !blob) return null;
    const head = new Uint8Array(await blob.slice(0, HEAD_BYTES).arrayBuffer());
    // The type the browser sent the bytes with, which Convex storage records (and the blob carries).
    const contentType = info.contentType || blob.type || "";
    return {
      size: info.size,
      contentType,
      head,
      async keep(key, meta = {}) {
        await ctx.runMutation(internal.blobs.record, {
          key,
          storageId,
          size: info.size,
          ...(contentType ? { contentType } : {}),
          meta,
        });
      },
      async discard() {
        await ctx.storage.delete(storageId);
      },
    };
  }
  const { key } = upload;
  if (!r2Configured()) return null;
  const url = await r2().getUrl(key, { expiresIn: 300 });
  const response = await fetch(url, { headers: { Range: `bytes=0-${HEAD_BYTES - 1}` } });
  if (response.status !== 200 && response.status !== 206) {
    await response.body?.cancel();
    return null;
  }
  const head = new Uint8Array(await response.arrayBuffer());
  const total = /\/(\d+)$/.exec(response.headers.get("Content-Range") ?? "")?.[1];
  const size = total ? Number(total) : head.byteLength;
  const contentType = response.headers.get("Content-Type") ?? "";
  return {
    size,
    contentType,
    head,
    async keep(_key, meta = {}) {
      await r2().syncMetadata(ctx, key);
      await ctx.runMutation(internal.blobs.record, { key, backend: "r2", size, contentType, meta });
    },
    async discard() {
      await r2().deleteObject(ctx, key);
    },
  };
}
