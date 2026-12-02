"use node";

import { ConvexError, v } from "convex/values";
import { SPLINE_TYPE, splineLink, splineLinkProblem } from "../packages/doc/src/embed";
import { fetchCapped } from "../src/lib/server/fetch-capped";
import { mayLoad, publicFetch } from "../src/lib/server/render/network";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, action } from "./_generated/server";
import { storeBytes } from "./assets";
import { publicFunction } from "./lib/access";
import {
  assetLimit,
  bareType,
  IMAGE_TYPES,
  MAX_SPLINE_BYTES,
  MAX_THUMBNAIL_BYTES,
  MAX_VIDEO_BYTES,
  newAssetKey,
  RIVE_TYPES,
  sniffRive,
  sniffVideo,
  THUMBNAIL_TYPES,
  VIDEO_TYPES,
} from "./lib/assets";
import { blobStore } from "./lib/blobStore";
import { FONT_TYPES, MAX_FONT_BYTES, sniffFontFormat } from "./lib/fontMeta";
import { r2 } from "./lib/r2";
import { thumbnailFormatOf } from "./lib/thumbnails";

// Finishing uploads (uploads.ts has the rules): authenticate, claim the upload once, look at the bytes that arrived,
// then keep them under a key the server mints. In Node, so a 50 MB clip fits in memory while it is checked and copied.

const refuse = (message: string, code = "invalid"): never => {
  throw new ConvexError({ code, message });
};

type Claim = { backend: "convex" | "r2"; stagingKey?: string; storageId?: Id<"_storage">; recoveredKey?: string };
type Arrived = { size: number; contentType: string; head: Uint8Array; bytes: Uint8Array | null };

const HEAD_BYTES = 64;

/** What the browser sent for a claimed upload: Convex storage is looked at in place, R2's staging object is read. */
async function arrived(ctx: ActionCtx, claim: Claim, limit: number): Promise<Arrived | null> {
  if (claim.backend === "convex" && claim.storageId) {
    const info = await ctx.runQuery(internal.blobs.storageInfo, { storageId: claim.storageId });
    const blob = info ? await ctx.storage.get(claim.storageId) : null;
    if (!info || !blob) return null;
    const head = new Uint8Array(await blob.slice(0, HEAD_BYTES).arrayBuffer());
    return { size: info.size, contentType: info.contentType || blob.type || "", head, bytes: null };
  }
  if (claim.backend === "r2" && claim.stagingKey) {
    const response = await fetch(await r2().getUrl(claim.stagingKey, { expiresIn: 300 }));
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const declared = Number(response.headers.get("Content-Length") ?? "0");
    if (declared > limit) {
      await response.body?.cancel();
      return {
        size: declared,
        contentType: response.headers.get("Content-Type") ?? "",
        head: new Uint8Array(),
        bytes: null,
      };
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    return {
      size: bytes.byteLength,
      contentType: response.headers.get("Content-Type") ?? "",
      head: bytes.slice(0, HEAD_BYTES),
      bytes,
    };
  }
  return null;
}

/** Keeps checked bytes under `key`: a Convex blob is recorded as it is; R2 bytes are written under the key. */
async function keep(
  ctx: ActionCtx,
  claim: Claim,
  got: Arrived,
  key: string,
  contentType: string,
  meta: Record<string, string>,
) {
  if (claim.backend === "convex" && claim.storageId) {
    const recorded = await ctx.runMutation(internal.blobs.record, {
      key,
      storageId: claim.storageId,
      size: got.size,
      contentType,
      meta,
    });
    if (!recorded) refuse("That upload was already used.");
    return;
  }
  await blobStore(ctx).put(key, got.bytes ?? new Uint8Array(), {
    contentType,
    meta,
    cacheControl: "public, max-age=31536000, immutable",
  });
  if (claim.stagingKey) await r2().deleteObject(ctx, claim.stagingKey);
}

/**
 * Keeps an upload unless its workspace has no storage left for it: asked first, so nothing is copied for nothing,
 * then settled when it is recorded (blobs.record), so uploads finishing at once can't share the same room. Refused
 * uploads are deleted with the reason.
 */
async function keepWithRoom(
  ctx: ActionCtx,
  key: string,
  bytes: number,
  fail: (message: string) => Promise<never>,
  keepIt: () => Promise<void>,
) {
  try {
    await ctx.runQuery(internal.blobs.requireRoom, { key, bytes });
    await keepIt();
  } catch (error) {
    const data = error instanceof ConvexError ? (error.data as { code?: string; message?: string }) : null;
    if (data?.code === "quota" && data.message) await fail(data.message);
    throw error;
  }
}

const NOT_EDITOR = "Viewers can open files but not change them.";
const UNSUPPORTED =
  "That isn't an image, video or Rive file Straye can place (PNG, JPG, WebP, GIF, AVIF, SVG, MP4, WebM or .riv).";

/**
 * Takes in an image, clip, Rive file or thumbnail the editor uploaded for a file: checks the type it was sent as, its
 * size and (for video and Rive) its first bytes, then records it under assets/<fileId>/ or thumbnails/<fileId>/. A
 * thumbnail becomes the file's card picture. Editors only. Refused uploads are deleted, and only them.
 */
export const finishAsset = publicFunction(
  action({
    args: {
      pass: v.string(),
      uploadId: v.id("pendingUploads"),
      kind: v.union(v.literal("asset"), v.literal("thumbnail")),
      storageId: v.optional(v.id("_storage")),
      format: v.optional(v.number()),
    },
    returns: v.object({ key: v.string(), url: v.string() }),
    handler: async (ctx, args): Promise<{ key: string; url: string }> => {
      // Who is asking comes first: nothing is touched for a pass that doesn't check out.
      const access: { fileId: Id<"files">; userId: string; editor: boolean } = await ctx.runQuery(
        internal.docOpsData.access,
        { pass: args.pass },
      );
      if (!access.editor) refuse(NOT_EDITOR, "not_allowed");
      const claim = await ctx.runMutation(internal.uploads.claim, {
        uploadId: args.uploadId,
        by: access.userId,
        kind: args.kind,
        fileId: access.fileId,
        ...(args.storageId ? { storageId: args.storageId } : {}),
      });
      if ("done" in claim && claim.done) return { key: claim.done.key, url: claim.done.url };
      const fail = async (message: string): Promise<never> => {
        await ctx.runMutation(internal.uploads.abandon, { uploadId: args.uploadId });
        return refuse(message);
      };
      if (claim.recoveredKey) return finishAssetSteps(ctx, args, access.fileId, claim.recoveredKey);
      const got = await arrived(ctx, claim, MAX_VIDEO_BYTES);
      if (!got) return fail("The upload didn't arrive. Try again.");
      const type = bareType(got.contentType);
      const extension =
        args.kind === "thumbnail"
          ? THUMBNAIL_TYPES[type]
          : (IMAGE_TYPES[type] ?? VIDEO_TYPES[type] ?? RIVE_TYPES[type]);
      const limit =
        args.kind === "thumbnail"
          ? { bytes: MAX_THUMBNAIL_BYTES, message: "Thumbnails can be up to 2 MB." }
          : assetLimit(type);
      if (!extension || !limit) return fail(args.kind === "thumbnail" ? "Thumbnails are images." : UNSUPPORTED);
      if (got.size > limit.bytes) return fail(limit.message);
      if (got.size === 0)
        return fail(
          VIDEO_TYPES[type] ? "The video is empty." : RIVE_TYPES[type] ? "The file is empty." : "The image is empty.",
        );
      if (VIDEO_TYPES[type] && !sniffVideo(type, got.head))
        return fail(`That file isn't a playable ${extension.toUpperCase()} video.`);
      // A Rive file is checked by its fingerprint and format version, whatever it was sent as.
      const riveProblem = RIVE_TYPES[type] ? sniffRive(got.head) : null;
      if (riveProblem) return fail(riveProblem);
      const key = newAssetKey(args.kind === "thumbnail" ? "thumbnails" : "assets", access.fileId, extension);
      await keepWithRoom(ctx, key, got.size, fail, () =>
        keep(ctx, claim, got, key, type, { fileId: access.fileId, uploadedBy: access.userId }),
      );
      return finishAssetSteps(ctx, args, access.fileId, key);
    },
  }),
);

/** What follows storing an asset (also where an interrupted finish resumes): a thumbnail is set, the result saved. */
async function finishAssetSteps(
  ctx: ActionCtx,
  args: { uploadId: Id<"pendingUploads">; kind: "asset" | "thumbnail"; format?: number },
  fileId: Id<"files">,
  key: string,
): Promise<{ key: string; url: string }> {
  if (args.kind === "thumbnail")
    await ctx.runMutation(internal.rooms.setThumbnail, { fileId, key, format: thumbnailFormatOf(args.format) });
  const url: string = await ctx.runQuery(internal.blobs.urlOf, { key });
  await ctx.runMutation(internal.uploads.complete, { uploadId: args.uploadId, result: { key, url } });
  return { key, url };
}

const style = v.union(v.literal("normal"), v.literal("italic"));

/**
 * Registers a font file the editor uploaded for its team: a WOFF2, WOFF, TTF or OTF by its first bytes, within 10 MB.
 * A second upload of the same family, weight and style replaces the first. Editors and admins with font uploads.
 */
export const finishFont = publicFunction(
  action({
    args: {
      uploadId: v.id("pendingUploads"),
      storageId: v.optional(v.id("_storage")),
      family: v.string(),
      weight: v.number(),
      style,
      fileName: v.string(),
    },
    returns: v.object({ id: v.id("fonts"), url: v.string() }),
    handler: async (ctx, args): Promise<{ id: Id<"fonts">; url: string }> => {
      const claims: { teamId: Id<"teams">; userId: string } = await ctx.runQuery(internal.fonts.claims, {});
      const claim = await ctx.runMutation(internal.uploads.claim, {
        uploadId: args.uploadId,
        by: claims.userId,
        kind: "font",
        teamId: claims.teamId,
        ...(args.storageId ? { storageId: args.storageId } : {}),
      });
      if ("done" in claim && claim.done) {
        if (!claim.done.fontId) return refuse("That upload was already used.");
        return { id: claim.done.fontId, url: claim.done.url };
      }
      const fail = async (message: string): Promise<never> => {
        await ctx.runMutation(internal.uploads.abandon, { uploadId: args.uploadId });
        return refuse(message);
      };
      const family = args.family.trim();
      let key: string;
      let format: keyof typeof FONT_TYPES;
      let size: number;
      if (claim.recoveredKey) {
        // An interrupted finish stored the font; register it now.
        const stored = await ctx.runQuery(internal.blobs.find, { key: claim.recoveredKey });
        const extension = claim.recoveredKey.split(".").pop() as keyof typeof FONT_TYPES;
        if (!stored || !(extension in FONT_TYPES) || !family) return refuse("That upload can't be finished.");
        key = claim.recoveredKey;
        format = extension;
        size = stored.size;
      } else {
        const got = await arrived(ctx, claim, MAX_FONT_BYTES);
        if (!got) return fail("The upload didn't arrive. Try again.");
        if (got.size > MAX_FONT_BYTES) return fail("Fonts can be up to 10 MB.");
        const sniffed = sniffFontFormat(got.head);
        if (!sniffed) return fail("That isn't a font Straye can use (WOFF2, WOFF, TTF or OTF).");
        if (!family) return fail("The font needs a family name.");
        format = sniffed;
        key = newAssetKey("fonts", claims.teamId, format);
        size = got.size;
        await keepWithRoom(ctx, key, got.size, fail, () =>
          keep(ctx, claim, got, key, FONT_TYPES[format], { teamId: claims.teamId, uploadedBy: claims.userId }),
        );
      }
      const registered = await ctx.runMutation(internal.fonts.register, {
        teamId: claims.teamId,
        userId: claims.userId,
        family,
        weight: Number.isFinite(args.weight) ? args.weight : 400,
        style: args.style,
        key,
        format,
        fileName: args.fileName || `font.${format}`,
        size,
      });
      if (!registered.id) return refuse("That font doesn't belong to your team.", "not_allowed");
      const url: string = await ctx.runQuery(internal.blobs.urlOf, { key });
      await ctx.runMutation(internal.uploads.complete, {
        uploadId: args.uploadId,
        result: { key, url, fontId: registered.id },
      });
      return { id: registered.id, url };
    },
  }),
);

/**
 * Keeps a Spline scene with a file: the .splinecode at a code export URL (https://prod.spline.design/<id>/
 * scene.splinecode), fetched once here so the file never depends on Spline's servers to draw it. The fetch reaches
 * the public internet only, checking every redirect and every address it dials (render/network.ts), reads 25 MB at
 * most, and the bytes must start like a scene. They are kept like an upload, against the workspace's storage.
 * Other Spline links (a viewer page, the editor) are refused with what to copy instead. Editors only.
 */
export const fetchSplineScene = publicFunction(
  action({
    args: { pass: v.string(), url: v.string() },
    returns: v.object({ url: v.string(), sourceUrl: v.string(), bytes: v.number() }),
    handler: async (ctx, args): Promise<{ url: string; sourceUrl: string; bytes: number }> => {
      const access: { fileId: Id<"files">; userId: string; editor: boolean } = await ctx.runQuery(
        internal.docOpsData.access,
        { pass: args.pass },
      );
      if (!access.editor) refuse(NOT_EDITOR, "not_allowed");
      const link = splineLink(args.url);
      if (!link) return refuse("That isn't a Spline link. Copy the code export URL that ends in scene.splinecode.");
      const problem = splineLinkProblem(link);
      if (problem) return refuse(problem);
      const bytes = await fetchCapped(link.url, {
        mayFetch: (url) => mayLoad(url, new Set()),
        fetcher: publicFetch,
        maxBytes: MAX_SPLINE_BYTES,
        tooLarge: "Spline scenes can be up to 25 MB. Make its textures smaller in Spline, then export it again.",
        refused: (status) =>
          status === 403 || status === 404
            ? "Spline has no published scene at that link. In Spline, choose Export, then Code, select Update, and copy the URL again."
            : `Spline didn't send the scene (error ${status}). Try pasting it again in a minute.`,
        fail: (message) => refuse(message),
      });
      const url = await storeBytes(ctx, access.fileId, access.userId, bytes, SPLINE_TYPE);
      return { url, sourceUrl: link.url, bytes: bytes.byteLength };
    },
  }),
);
