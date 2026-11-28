import { CanvasDoc, ShellDoc } from "@straye/doc";
import { installDocEngines } from "@straye/doc/engines";
import * as Y from "yjs";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { SHELL } from "./syncAccess";

// Booleans (paper.js) and shader fills load up front here; the editor loads them only when a file needs them.
installDocEngines();

// A new file's shell, with its first page, written with the file row so the file opens with a page at once.

export async function seedShell(ctx: MutationCtx, fileId: Id<"files">): Promise<void> {
  const ydoc = new Y.Doc();
  const writer = new CanvasDoc(new Y.Doc(), { shell: new ShellDoc(ydoc), origin: "init" });
  writer.ensurePage();
  writer.dispose();
  const update = Y.encodeStateAsUpdate(ydoc);
  await ctx.db.insert("docUpdates", {
    fileId,
    doc: SHELL,
    data: update.slice().buffer as ArrayBuffer,
    by: "system",
    quiet: true,
  });
}
