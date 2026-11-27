import { CanvasDoc, followRenames, renderDocumentHtml, type ShellDoc } from "@straye/doc";
import type * as Y from "yjs";
import { fontFaceCss, googleFontUrl, loadCatalog } from "~/editor/fonts";
import { type ConvexEnv, convexOp } from "./convex";
import { ToolError } from "./results";
import { type RoomCall, type RoomDeps, type RoomOutcome, runRoomTool } from "./room-tools";
import { outlineTextInWorker, type TextOutline } from "./text-fonts";
import { type Agent, agentUserId } from "./working";

// What a file's shell and page rooms run for the MCP server. Kept out of file-shell.ts and page-room.ts so the
// Durable Objects only wire it up.

export type McpRoomCall = RoomCall & { agent: Agent };

/** A team font the render page draws with. */
export type RenderFont = { family: string; weight: number; style: "normal" | "italic"; url: string };

/**
 * Runs a tool as the agent: every change is one transaction whose origin names the agent, so the room credits the
 * edit to `agent:<accessKeyId>` and editors' undo stacks treat it as someone else's change, never their own. The doc
 * is one page's (or none, in the shell) on the file's shell, and a token renamed here goes on the shell's rename log
 * for the other pages (packages/doc paged.ts).
 */
export async function runMcpInRoom(
  ydoc: Y.Doc,
  call: McpRoomCall,
  deps: RoomDeps,
  paged: { shell: ShellDoc; pageId?: string },
): Promise<RoomOutcome> {
  const origin = { userId: agentUserId(call.agent.keyId), agent: true };
  const doc = new CanvasDoc(ydoc, {
    origin,
    shell: paged.shell,
    ...(paged.pageId ? { pageId: paged.pageId } : {}),
  });
  followRenames(doc);
  try {
    return await runRoomTool(doc, call, deps);
  } finally {
    doc.dispose();
  }
}

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};
const MAX_BYTES = 25 * 1024 * 1024;

function randomKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Stores a data: URL image with the file, like an upload from the editor, and returns its URL. */
export async function storeDataUrl(bucket: R2Bucket, fileId: string, keyId: string, dataUrl: string): Promise<string> {
  const match = /^data:([\w/+.-]+)(?:;[\w=-]+)*;base64,(.*)$/s.exec(dataUrl);
  const type = match?.[1]?.toLowerCase() ?? "";
  const extension = EXTENSIONS[type];
  if (!match || !extension)
    throw new ToolError("That data: URL isn't an image Straye can place (PNG, JPG, WebP, GIF, AVIF or SVG).");
  let binary: string;
  try {
    binary = atob(match[2] ?? "");
  } catch {
    throw new ToolError("That data: URL isn't valid base64.");
  }
  if (binary.length > MAX_BYTES) throw new ToolError("Images can be up to 25 MB.");
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const key = `assets/${fileId}/${randomKey()}.${extension}`;
  await bucket.put(key, bytes, {
    httpMetadata: {
      contentType: type === "image/jpg" ? "image/jpeg" : type,
      cacheControl: "public, max-age=31536000, immutable",
    },
    customMetadata: { fileId, uploadedBy: agentUserId(keyId) },
  });
  return `/api/assets/${key}`;
}

/**
 * A text layer outlined in the Worker with the file's team fonts (from Convex, read from R2) or Google Fonts, for
 * boolean_nodes. A missing font list falls back to Google rather than failing.
 */
export async function outlineTextWithTeamFonts(
  env: ConvexEnv & { FILES?: R2Bucket },
  fileId: string,
  doc: CanvasDoc,
  id: string,
): Promise<TextOutline> {
  const teamFonts = await convexOp<RenderFont[]>(env, "fileFonts", { fileId }).catch(() => []);
  return outlineTextInWorker(doc, id, {
    teamFonts,
    readAsset: async (key) => {
      const object = await env.FILES?.get(key);
      return object ? object.arrayBuffer() : null;
    },
  });
}

/**
 * Sans families with the symbols designs use (geometric shapes, arrows, check marks, math), tried after each node's
 * font. Browser Rendering's own fallback drew a missing ▲ in Liberation Serif; a person's browser uses a sans
 * symbol font like Segoe UI Symbol, so the page asks Google for sans ones. They only download when a glyph needs them.
 */
export const SYMBOL_FALLBACK = ["Noto Sans Symbols 2", "Noto Sans Math"];

/**
 * The page the browser draws for screenshots and exports: the artboards holding the requested nodes. One artboard
 * sits at the top left; several keep their places on the canvas so they don't overlap. Team fonts come as
 * @font-face rules; every other family loads from Google with exactly the weights the catalogue lists for it.
 */
export async function renderRoomHtml(
  ydoc: Y.Doc | CanvasDoc,
  nodeIds: string[],
  origin: string,
  teamFonts: RenderFont[] = [],
): Promise<string> {
  await loadCatalog();
  // A page room passes its page doc, opened on the shell so instances can draw mains from other pages.
  const doc = ydoc instanceof CanvasDoc ? ydoc : new CanvasDoc(ydoc);
  const tops = [...new Set(nodeIds.filter((id) => doc.has(id)).map((id) => doc.topLevelOf(id)))];
  const team = new Set(teamFonts.map((font) => font.family.toLowerCase()));
  return renderDocumentHtml(doc, tops, {
    origin,
    fontUrl: (family) => (team.has(family.toLowerCase()) ? null : googleFontUrl(family)),
    fontFaces: fontFaceCss(teamFonts),
    keepPlace: tops.length > 1,
    fallbackFamilies: SYMBOL_FALLBACK,
  });
}
