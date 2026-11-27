import { CanvasDoc, followRenames, renderDocumentHtml, type ShellDoc } from "@straye/doc";
import type * as Y from "yjs";
// Relative, not "~/": Convex bundles this for its doc operations (convex/docOps.ts).
import { fontFaceCss, googleFontUrl, loadCatalog } from "../../../editor/fonts";
import { type RoomCall, type RoomDeps, type RoomOutcome, runRoomTool } from "./room-tools";
import { type Agent, agentUserId } from "./working";

// What the server runs on a file's docs for the MCP server (convex/docOps.ts): a tool as the agent, and the render
// page for screenshots and exports.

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
