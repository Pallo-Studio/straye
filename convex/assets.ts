import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction, mutation } from "./_generated/server";
import { publicFunction } from "./lib/access";
import {
  assetLimit,
  assetUrl,
  assetUrlFor,
  bareType,
  IMAGE_TYPES,
  MAX_ASSET_BYTES,
  MAX_THUMBNAIL_BYTES,
  newAssetKey,
  RIVE_TYPES,
  SPLINE_TYPES,
  sniffRive,
  sniffSpline,
  THUMBNAIL_TYPES,
  VIDEO_TYPES,
} from "./lib/assets";
import { blobStore } from "./lib/blobStore";
import { EXPORT_LINK_TTL_MS, exportLinkQuery } from "./lib/exportLinks";
import { r2Configured } from "./lib/r2";
import { canEdit } from "./lib/roomToken";
import { syncAccess } from "./lib/syncAccess";
import { createUpload } from "./uploads";

// A file's uploads, straight from the browser to storage: images, video clips and Rive files the editor places
// (assets/<fileId>/)
// and the dashboard thumbnail it draws (thumbnails/<fileId>/). The editor asks `uploadUrl` for a target with its room
// pass, sends the bytes there, then `finishUpload` checks what arrived (type, size, a video's container) and records
// it under its key. Editors only. Served at assetUrl(key) (lib/assets.ts, http.ts /assets/).
//
// Also the server's own writes for the MCP tools: `storeAsset` and `storeDataUrl` (images an agent hands over),
// `storeExport` (export downloads, behind a signed link that lasts an hour) and `storeThumbnail` (server drawn).

const kind = v.union(v.literal("asset"), v.literal("thumbnail"));

const refuse = (message: string, code = "invalid"): never => {
  throw new ConvexError({ code, message });
};

const NOT_EDITOR = "Viewers can open files but not change them.";
const UNSUPPORTED =
  "That isn't an image, video or Rive file Straye can place (PNG, JPG, WebP, GIF, AVIF, SVG, MP4, WebM or .riv).";

/**
 * Where the browser sends an image, clip or thumbnail for a file (finished by uploadsNode.finishAsset, which checks
 * the bytes). Editors only; `type` is checked here so an unsupported file fails before it is sent.
 */
export const uploadUrl = publicFunction(
  mutation({
    args: { pass: v.string(), kind, type: v.string() },
    returns: v.object({
      uploadId: v.id("pendingUploads"),
      url: v.string(),
      method: v.union(v.literal("POST"), v.literal("PUT")),
    }),
    handler: async (ctx, args) => {
      const access = await syncAccess(ctx, args.pass);
      if (!canEdit(access.claims.role)) refuse(NOT_EDITOR, "not_allowed");
      const type = bareType(args.type);
      const known =
        args.kind === "thumbnail"
          ? THUMBNAIL_TYPES[type]
          : (IMAGE_TYPES[type] ?? VIDEO_TYPES[type] ?? RIVE_TYPES[type]);
      if (!known) refuse(args.kind === "thumbnail" ? "Thumbnails are images." : UNSUPPORTED);
      return createUpload(ctx, { kind: args.kind, fileId: access.fileId, by: access.claims.userId });
    },
  }),
);

// ---- The MCP server's writes (convex/mcpTools.ts calls the helpers directly, in the tool call's own action) ----

/** Stores bytes the server made (an agent's image, a rendered social image) with the file, as an upload is. */
export async function storeBytes(
  ctx: ActionCtx,
  fileId: Id<"files">,
  uploadedBy: string,
  bytes: Uint8Array,
  type: string,
): Promise<string> {
  const extension = IMAGE_TYPES[type] ?? VIDEO_TYPES[type] ?? RIVE_TYPES[type] ?? SPLINE_TYPES[type];
  const limit = assetLimit(type);
  if (!extension || !limit) return refuse(UNSUPPORTED);
  if (bytes.byteLength > limit.bytes) refuse(limit.message);
  if (RIVE_TYPES[type]) {
    const problem = sniffRive(bytes.subarray(0, 16));
    if (problem) refuse(problem);
  }
  // A Spline scene arrives fetched from its code export (uploadsNode.ts fetchSplineScene, place_spline), never as an
  // upload, and is checked by its first bytes here as it is kept.
  if (SPLINE_TYPES[type]) {
    const problem = sniffSpline(bytes.subarray(0, 16));
    if (problem) refuse(problem);
  }
  const key = newAssetKey("assets", fileId, extension as string);
  await ctx.runQuery(internal.blobs.requireRoom, { key, bytes: bytes.byteLength });
  await blobStore(ctx).put(key, bytes, {
    contentType: type,
    meta: { fileId, uploadedBy },
    cacheControl: "public, max-age=31536000, immutable",
  });
  return assetUrlFor(key, r2Configured() ? "r2" : "convex");
}

export const storeAsset = internalAction({
  args: { fileId: v.id("files"), agentKeyId: v.string(), bytes: v.bytes(), type: v.string() },
  returns: v.string(),
  handler: async (ctx, args) =>
    storeBytes(ctx, args.fileId, `agent:${args.agentKeyId}`, new Uint8Array(args.bytes), bareType(args.type)),
});

/** A data: URL image an agent passed, stored with the file like an upload from the editor; answers its URL. */
export async function storeDataUrlImage(
  ctx: ActionCtx,
  fileId: Id<"files">,
  agentKeyId: string,
  dataUrl: string,
): Promise<string> {
  const match = /^data:([\w/+.-]+)(?:;[\w=-]+)*;base64,(.*)$/s.exec(dataUrl.replace(/\s+/g, ""));
  const declared = match?.[1]?.toLowerCase() ?? "";
  const type = declared === "image/jpg" ? "image/jpeg" : declared;
  if (!match || !IMAGE_TYPES[type])
    refuse("That data: URL isn't an image Straye can place (PNG, JPG, WebP, GIF, AVIF or SVG).");
  let binary = "";
  try {
    binary = atob(match?.[2] ?? "");
  } catch {
    refuse("That data: URL isn't valid base64.");
  }
  if (binary.length > MAX_ASSET_BYTES) refuse("Images can be up to 25 MB.");
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return storeBytes(ctx, fileId, `agent:${agentKeyId}`, bytes, type);
}

export const storeDataUrl = internalAction({
  args: { fileId: v.id("files"), agentKeyId: v.string(), dataUrl: v.string() },
  returns: v.string(),
  handler: async (ctx, { fileId, agentKeyId, dataUrl }) => storeDataUrlImage(ctx, fileId, agentKeyId, dataUrl),
});

const safeName = (name: string) =>
  name
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim() || "Export";

export type StoredExport = { url: string; fileName: string; key: string; expiresAt: number };

/**
 * Stores a file an MCP export tool made under exports/<fileId>/ and returns a download link that lasts an hour:
 * a presigned R2 GET when the bucket holds it, else the Convex /assets route with an HMAC signature
 * (lib/exportLinks.ts). Never the public asset origin: an export can be a whole design.
 */
export async function storeExportFile(
  ctx: ActionCtx,
  args: {
    fileId: Id<"files">;
    agentKeyId: string;
    name: string;
    extension: string;
    contentType: string;
    bytes: Uint8Array;
  },
): Promise<StoredExport> {
  const extension = args.extension.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  const fileName = `${safeName(args.name)}.${extension}`;
  const key = newAssetKey("exports", args.fileId, extension);
  const disposition = `attachment; filename="${fileName.replace(/"/g, "")}"`;
  const blobs = blobStore(ctx);
  await blobs.put(key, args.bytes, {
    contentType: args.contentType,
    disposition,
    meta: { fileId: args.fileId, exportedBy: `agent:${args.agentKeyId}`, fileName },
  });
  const now = Date.now();
  const expiresAt = now + EXPORT_LINK_TTL_MS;
  if (r2Configured()) {
    const url = await blobs.url(key, { expiresIn: Math.round(EXPORT_LINK_TTL_MS / 1000) });
    if (url) return { url, fileName, key, expiresAt };
  }
  const secret = process.env.ROOM_TOKEN_SECRET?.trim() ?? "";
  if (!secret) refuse("ROOM_TOKEN_SECRET isn't set on this deployment.", "misconfigured");
  const site = (process.env.CONVEX_SITE_URL ?? "").replace(/\/+$/, "");
  return {
    url: `${assetUrl(key, `${site}/assets`)}?${await exportLinkQuery(key, secret, now)}`,
    fileName,
    key,
    expiresAt,
  };
}

export const storeExport = internalAction({
  args: {
    fileId: v.id("files"),
    agentKeyId: v.string(),
    name: v.string(),
    extension: v.string(),
    contentType: v.string(),
    bytes: v.bytes(),
  },
  returns: v.object({ url: v.string(), fileName: v.string(), key: v.string(), expiresAt: v.number() }),
  handler: async (ctx, args) => storeExportFile(ctx, { ...args, bytes: new Uint8Array(args.bytes) }),
});

/**
 * A server-drawn thumbnail (convex/render.ts, after an agent's edits), stored and made the file's card picture as
 * an editor's upload is (finishUpload). Answers the key, or null when the file is gone.
 */
export async function storeThumbnail(
  ctx: ActionCtx,
  fileId: Id<"files">,
  bytes: Uint8Array,
  type: string,
  format: number,
): Promise<string> {
  const extension = THUMBNAIL_TYPES[type] ?? refuse("Thumbnails are images.");
  if (bytes.byteLength > MAX_THUMBNAIL_BYTES) refuse("Thumbnails can be up to 2 MB.");
  const key = newAssetKey("thumbnails", fileId, extension);
  await blobStore(ctx).put(key, bytes, { contentType: type, meta: { fileId, uploadedBy: "system" } });
  await ctx.runMutation(internal.rooms.setThumbnail, { fileId, key, format });
  return key;
}
