import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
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
  /** The copy of a file these images are for, whose room was held when it was made (blobs.record). */
  hold?: Id<"files">;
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
        try {
          await ctx.runMutation(internal.blobs.record, {
            key,
            backend: "r2",
            size: body.byteLength,
            contentType,
            meta,
            ...(options.hold ? { hold: options.hold } : {}),
          });
        } catch (error) {
          // Refused (no room left): the object written above goes too.
          await r2().deleteObject(ctx, key);
          throw error;
        }
        return;
      }
      const storageId = await ctx.storage.store(toBlob(body, contentType));
      try {
        await ctx.runMutation(internal.blobs.record, {
          key,
          storageId,
          size: body.byteLength,
          contentType,
          meta,
          ...(options.hold ? { hold: options.hold } : {}),
        });
      } catch (error) {
        await ctx.storage.delete(storageId);
        throw error;
      }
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
