import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalMutation, internalQuery } from "./_generated/server";
import { editorMutation, publicFunction, refuse, requireRole } from "./lib/access";
import { requireFolder } from "./lib/files";

/** The browser resizes and rasterizes uploads, including SVG, to a small PNG. */
export function validateImage(bytes: ArrayBuffer) {
  if (bytes.byteLength < 24 || bytes.byteLength > 512 * 1024) refuse("Choose a smaller image.");
  const data = new Uint8Array(bytes);
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (
    !signature.every((byte, index) => data[index] === byte) ||
    new TextDecoder().decode(data.slice(12, 16)) !== "IHDR"
  )
    refuse("Choose a valid image.");
  const view = new DataView(bytes);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (!width || !height || width > 512 || height > 512)
    refuse("Project images must be at most 512 pixels wide and tall.");
}

export const checkAccess = internalQuery({
  args: { folderId: v.id("folders") },
  returns: v.null(),
  handler: async (ctx, { folderId }) => {
    await requireFolder(ctx, await requireRole(ctx, "editor"), folderId);
    return null;
  },
});

export const attach = internalMutation({
  args: { folderId: v.id("folders"), storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { folderId, storageId }) => {
    const folder = await requireFolder(ctx, await requireRole(ctx, "editor"), folderId);
    if (folder.imageStorageId) await ctx.storage.delete(folder.imageStorageId);
    await ctx.db.patch(folderId, { imageStorageId: storageId });
    return null;
  },
});

export const upload = publicFunction(
  action({
    args: { folderId: v.id("folders"), bytes: v.bytes() },
    returns: v.null(),
    handler: async (ctx, { folderId, bytes }): Promise<null> => {
      await ctx.runQuery(internal.projectImages.checkAccess, { folderId });
      validateImage(bytes);
      const storageId = await ctx.storage.store(new Blob([bytes], { type: "image/png" }));
      try {
        await ctx.runMutation(internal.projectImages.attach, { folderId, storageId });
      } catch (error) {
        await ctx.storage.delete(storageId);
        throw error;
      }
      return null;
    },
  }),
);

export const remove = editorMutation({
  args: { folderId: v.id("folders") },
  returns: v.null(),
  handler: async (ctx, { folderId }) => {
    const folder = await requireFolder(ctx, ctx.access, folderId);
    if (folder.imageStorageId) await ctx.storage.delete(folder.imageStorageId);
    await ctx.db.patch(folderId, { imageStorageId: undefined });
    return null;
  },
});
