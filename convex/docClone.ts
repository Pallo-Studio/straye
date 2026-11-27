"use node";

import { ShellDoc } from "@straye/doc";
import { v } from "convex/values";
import * as Y from "yjs";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { appendUpdates, loadDoc } from "./lib/docLoad";
import { SHELL } from "./lib/syncAccess";

// Fills a just-made copy of a file (files.duplicate, Copy to organisation, MCP create_file with a clone) from its
// original: the shell and every page it lists, each written as the copy's first update. Uploaded images stay where
// the original keeps them; their URLs are capabilities, so the copy shows them as the original does.

export const cloneFile = internalAction({
  args: { from: v.id("files"), to: v.id("files") },
  returns: v.object({ docs: v.number() }),
  handler: async (ctx, { from, to }) => {
    const shell = await loadDoc(ctx, from, SHELL);
    const pageIds = new ShellDoc(shell.ydoc).pages().map((page) => page.id);
    const docs = [{ doc: SHELL, ydoc: shell.ydoc }];
    for (const pageId of pageIds) docs.push({ doc: pageId, ydoc: (await loadDoc(ctx, from, pageId)).ydoc });
    // Split across calls as needed: a big page is more than one mutation may carry.
    await appendUpdates(
      ctx,
      to,
      docs.map(({ doc, ydoc }) => ({ doc, data: Y.encodeStateAsUpdate(ydoc) })),
      { by: "system", quiet: true },
    );
    // The copy's pages are published into its shell as any edited page would be.
    for (const pageId of pageIds) await ctx.runAction(internal.docWork.publish, { fileId: to, pageId });
    return { docs: docs.length };
  },
});
