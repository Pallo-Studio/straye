import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction, mutation } from "./_generated/server";
import { publicFunction } from "./lib/access";
import {
  assetUrl,
  assetUrlFor,
  bareType,
  IMAGE_TYPES,
  MAX_ASSET_BYTES,
  MAX_VIDEO_BYTES,
  newAssetKey,
  THUMBNAIL_TYPES,
  VIDEO_TYPES,
} from "./lib/assets";
import { blobStore } from "./lib/blobStore";
import { EXPORT_LINK_TTL_MS, exportLinkQuery } from "./lib/exportLinks";
import { r2Configured } from "./lib/r2";
import { canEdit } from "./lib/roomToken";
import { syncAccess } from "./lib/syncAccess";
import { createUpload } from "./uploads";

// A file's uploads, straight from the browser to storage: images and video clips the editor places (assets/<fileId>/)
// and the dashboard thumbnail it draws (thumbnails/<fileId>/). The editor asks `uploadUrl` for a target with its room
// pass, sends the bytes there, then `finishUpload` checks what arrived (type, size, a video's container) and records
// it under its key. Editors only. Served at assetUrl(key) (lib/assets.ts, http.ts /assets/).
//
// Also the server's own writes for the MCP tools: `storeAsset` and `storeDataUrl` (images an agent hands over), and
// `storeExport` (export downloads, behind a signed link that lasts an hour).

const kind = v.union(v.literal("asset"), v.literal("thumbnail"));

const refuse = (message: string, code = "invalid"): never => {
  throw new ConvexError({ code, message });
};

const NOT_EDITOR = "Viewers can open files but not change them.";
const UNSUPPORTED = "That isn't an image or video Straye can place (PNG, JPG, WebP, GIF, AVIF, SVG, MP4 or WebM).";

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
      const known = args.kind === "thumbnail" ? THUMBNAIL_TYPES[type] : (IMAGE_TYPES[type] ?? VIDEO_TYPES[type]);
      if (!known) refuse(args.kind === "thumbnail" ? "Thumbnails are images." : UNSUPPORTED);
      return createUpload(ctx, { kind: args.kind, fileId: access.fileId, by: access.claims.userId });
    },
  }),
);

// ---- The MCP server's writes (it reaches these once it runs in Convex) ----

/** Stores bytes the server made (an agent's image, a rendered social image) with the file, as an upload is. */
async function storeBytes(
  ctx: ActionCtx,
  fileId: Id<"files">,
  uploadedBy: string,
  bytes: Uint8Array,
  type: string,
): Promise<string> {
  const extension = IMAGE_TYPES[type] ?? VIDEO_TYPES[type];
  if (!extension) refuse(UNSUPPORTED);
  if (bytes.byteLength > (VIDEO_TYPES[type] ? MAX_VIDEO_BYTES : MAX_ASSET_BYTES))
    refuse(VIDEO_TYPES[type] ? "Videos can be up to 50 MB." : "Images can be up to 25 MB.");
  const key = newAssetKey("assets", fileId, extension as string);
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

/** Stores a data: URL image an agent passed with the file, like an upload from the editor, and returns its URL. */
export const storeDataUrl = internalAction({
  args: { fileId: v.id("files"), agentKeyId: v.string(), dataUrl: v.string() },
  returns: v.string(),
  handler: async (ctx, { fileId, agentKeyId, dataUrl }) => {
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
  },
});

const safeName = (name: string) =>
  name
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim() || "Export";

/**
 * Stores a file an MCP export tool made under exports/<fileId>/ and returns a download link that lasts an hour:
 * a presigned R2 GET when the bucket holds it, else the Convex /assets route with an HMAC signature
 * (lib/exportLinks.ts). Never the public asset origin: an export can be a whole design.
 */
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
  handler: async (ctx, args) => {
    const extension = args.extension.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
    const fileName = `${safeName(args.name)}.${extension}`;
    const key = newAssetKey("exports", args.fileId, extension);
    const disposition = `attachment; filename="${fileName.replace(/"/g, "")}"`;
    const blobs = blobStore(ctx);
    await blobs.put(key, new Uint8Array(args.bytes), {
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
  },
});
