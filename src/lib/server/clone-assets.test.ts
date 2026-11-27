import { describe, expect, it } from "vitest";
import { copyAssets } from "./clone-assets";

const SOURCE = "sourcefile1";
const COPY = "copyfile1";
const A = "0123456789abcdef01234567.png";
const B = "89abcdef0123456789abcdef.webp";

describe("copyAssets", () => {
  it("copies each upload under the copy's prefix with its metadata, skipping missing ones", async () => {
    const stored = new Map<
      string,
      { bytes: Uint8Array; httpMetadata?: unknown; customMetadata?: Record<string, string> }
    >();
    stored.set(`assets/${SOURCE}/${A}`, {
      bytes: new Uint8Array([1, 2, 3]),
      httpMetadata: { contentType: "image/png" },
      customMetadata: { fileId: SOURCE, uploadedBy: "u1" },
    });
    const bucket = {
      get: async (key: string) => {
        const row = stored.get(key);
        if (!row) return null;
        return {
          size: row.bytes.byteLength,
          httpMetadata: row.httpMetadata,
          customMetadata: row.customMetadata,
          body: null,
          arrayBuffer: async () => row.bytes.buffer,
        };
      },
      put: async (
        key: string,
        value: ArrayBuffer,
        options: { httpMetadata?: unknown; customMetadata?: Record<string, string> },
      ) => {
        stored.set(key, { bytes: new Uint8Array(value), ...options });
        return null;
      },
    } as unknown as Pick<R2Bucket, "get" | "put">;
    expect(await copyAssets(bucket, SOURCE, COPY, [A, B])).toBe(1);
    expect(stored.get(`assets/${COPY}/${A}`)).toMatchObject({
      bytes: new Uint8Array([1, 2, 3]),
      httpMetadata: { contentType: "image/png" },
      customMetadata: { fileId: COPY, uploadedBy: "u1" },
    });
  });
});
