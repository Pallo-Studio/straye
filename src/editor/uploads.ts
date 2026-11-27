import type { ConvexReactClient } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

// Uploads go straight from the browser to storage (convex/assets.ts, convex/fonts.ts): Convex hands out a target,
// the browser sends the bytes there, and Convex checks what arrived before recording it. A target is Convex
// storage (POST, which answers with the storage id) or a presigned R2 PUT (the key it lands under is known).

export type UploadTarget = { url: string; method: "POST" | "PUT"; key: string | null };

/** What `finishUpload` needs to find the upload again. */
export type SentUpload = { storageId: Id<"_storage"> } | { key: string };

/** Sends `body` to an upload target, with its type (Convex records it; R2 stores it with the object). */
export async function sendUpload(target: UploadTarget, body: Blob, type: string): Promise<SentUpload> {
  const response = await fetch(target.url, { method: target.method, headers: { "Content-Type": type }, body });
  if (!response.ok) throw new Error(`The upload didn't go through (${response.status}).`);
  if (target.method === "PUT") {
    if (!target.key) throw new Error("The upload has no key.");
    return { key: target.key };
  }
  const answer = (await response.json().catch(() => null)) as { storageId?: string } | null;
  if (!answer?.storageId) throw new Error("The upload didn't go through.");
  return { storageId: answer.storageId as Id<"_storage"> };
}

/** An Error with what Convex meant people to read, for toasts. */
export function readable(error: unknown, fallback: string): Error {
  if (error instanceof ConvexError) {
    const message = (error.data as { message?: string } | null)?.message;
    return new Error(message ?? fallback);
  }
  return error instanceof Error ? error : new Error(fallback);
}

/** Uploads an image or a clip for a file (editors), resolving to its asset URL. */
export async function uploadAsset(
  convex: ConvexReactClient,
  pass: () => Promise<string>,
  file: Blob,
  kind: "asset" | "thumbnail" = "asset",
  format?: number,
): Promise<string> {
  const type = file.type || "application/octet-stream";
  try {
    const token = await pass();
    const target = await convex.mutation(api.assets.uploadUrl, { pass: token, kind, type });
    const sent = await sendUpload(target, file, type);
    const done = await convex.action(api.assets.finishUpload, {
      pass: await pass(),
      kind,
      ...sent,
      ...(format !== undefined ? { format } : {}),
    });
    return done.url;
  } catch (error) {
    throw readable(error, "The upload didn't go through.");
  }
}
