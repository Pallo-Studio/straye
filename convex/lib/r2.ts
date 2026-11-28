import { R2 } from "@convex-dev/r2";
import { components } from "../_generated/api";

// The R2 backend for stored blobs (lib/blobStore.ts), through the @convex-dev/r2 component. Chosen when all four
// R2_* variables are set on the deployment; any S3-compatible store works (MinIO locally: R2_ENDPOINT
// http://127.0.0.1:9000, an IP address, so requests use path-style URLs). Without them blobs go to Convex storage.

export const R2_ENV = ["R2_BUCKET", "R2_ENDPOINT", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"] as const;

export function r2Configured(): boolean {
  return R2_ENV.every((name) => !!process.env[name]?.trim());
}

/** A client for the configured bucket, made per call so env changes apply at once. */
export function r2(): R2 {
  if (!r2Configured()) throw new Error(`R2 isn't configured: set ${R2_ENV.join(", ")}.`);
  return new R2(components.r2, {
    bucket: process.env.R2_BUCKET?.trim(),
    endpoint: process.env.R2_ENDPOINT?.trim(),
    accessKeyId: process.env.R2_ACCESS_KEY_ID?.trim(),
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY?.trim(),
  });
}
