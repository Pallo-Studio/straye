import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";

// One interface for stored blobs, whatever holds them. Today: Convex file storage, which every deployment has
// (self-hosted included). R2 for hosted Straye plugs in here.

export type StoredBlob = { size: number; meta: Record<string, string>; bytes(): Promise<Uint8Array> };

export type BlobStore = {
  put(key: string, body: Uint8Array, options?: { contentType?: string; meta?: Record<string, string> }): Promise<void>;
  get(key: string): Promise<StoredBlob | null>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
};

export function blobStore(ctx: ActionCtx): BlobStore {
  return {
    async put(key, body, options = {}) {
      const storageId = await ctx.storage.store(
        new Blob([body.slice().buffer as ArrayBuffer], { type: options.contentType ?? "application/octet-stream" }),
      );
      await ctx.runMutation(internal.blobs.record, {
        key,
        storageId,
        size: body.byteLength,
        meta: options.meta ?? {},
      });
    },
    async get(key) {
      const found = await ctx.runQuery(internal.blobs.find, { key });
      if (!found) return null;
      return {
        size: found.size,
        meta: found.meta,
        async bytes() {
          const blob = await ctx.storage.get(found.storageId);
          if (!blob) throw new Error(`The blob ${key} is gone from storage.`);
          return new Uint8Array(await blob.arrayBuffer());
        },
      };
    },
    async exists(key) {
      return (await ctx.runQuery(internal.blobs.find, { key })) !== null;
    },
    async delete(key) {
      await ctx.runMutation(internal.blobs.remove, { key });
    },
  };
}
