import { CanvasDoc, type PageSnapshot, toPageSnapshot, toShellSnapshot, toSnapshot } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { FakePagedFile } from "./paged-fakes";
import { MAX_SNAPSHOT_BYTES, RestoreRefused, restoreShellParts, restoreVersion } from "./version-restore";

// Restoring versions of a paged file on the server: a manifest (format 2) page by page, and a whole-file snapshot
// saved before the file moved to per-page rooms (format 1), split into pages.

function whole() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  const home = doc.ensurePage();
  doc.renamePage(home, "Home");
  const about = doc.createPage("About");
  doc.createTokens([{ name: "color-brand", type: "color", light: "#296FF0" }]);
  const [hero] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Hero",
        styles: { left: 0, top: 0, width: 400, height: 300, backgroundColor: "var(--color-brand)" },
        children: [{ type: "text", name: "Title", text: "Hello" }],
      },
    ],
    { parentId: null, pageId: home },
  ) as [string];
  const [team] = doc.insertSpecs(
    [{ type: "frame", name: "Team", styles: { left: 0, top: 0, width: 200, height: 200 } }],
    {
      parentId: null,
      pageId: about,
    },
  ) as [string];
  return { doc, home, about, hero, team };
}

/** A paged file and the deps Convex gives restoreVersion, with the blob store as a map and every step logged. */
function setup(stored: Record<string, { body: unknown; manifest: boolean; size?: number }>) {
  const { doc, home, about, hero, team } = whole();
  const file = FakePagedFile.from(doc);
  const log: string[] = [];
  const deps = {
    read: async (key: string) => {
      const entry = stored[key];
      if (!entry) return null;
      return {
        size: entry.size ?? JSON.stringify(entry.body).length,
        manifest: entry.manifest,
        json: async () => structuredClone(entry.body),
      };
    },
    readPage: async (key: string) => (stored[key]?.body as PageSnapshot | undefined) ?? null,
    saveBefore: async () => {
      log.push("before");
      return { versionId: "v-before", key: "snapshots/f/1-0000000000000000.json", createdAt: 1 };
    },
    restoreShell: async (parts: Parameters<typeof restoreShellParts>[1]) => {
      log.push("shell");
      restoreShellParts(file.shell, parts, { userId: "user1" });
    },
    restorePage: async (pageId: string, nodes: PageSnapshot["nodes"]) => {
      log.push(`page:${pageId}`);
      await file.restoreOn(pageId, nodes);
    },
  };
  return { file, deps, log, home, about, hero, team };
}

describe("restoring a version of a paged file", () => {
  it("restores a manifest: the shell's pages and tokens, then each page's nodes, one page room at a time", async () => {
    const stored: Record<string, { body: unknown; manifest: boolean }> = {};
    const { file, deps, log, home, about, hero, team } = setup(stored);
    // The version, as the shell and page rooms saved it.
    const shell = toShellSnapshot(file.shell);
    const pages = Object.fromEntries(
      shell.pages.map((page) => [`snapshots/f/pages/${page.id}/x.json`, toPageSnapshot(file.read(page.id), page.id)]),
    );
    const manifest = {
      format: 2,
      pages: shell.pages,
      tokens: shell.tokens,
      mains: shell.mains,
      pageKeys: Object.fromEntries(shell.pages.map((page) => [page.id, `snapshots/f/pages/${page.id}/x.json`])),
    };
    stored["snapshots/f/2-0000000000000000.json"] = { body: manifest, manifest: true };
    for (const [key, page] of Object.entries(pages)) stored[key] = { body: page, manifest: false };

    // Then the file changes: a page renamed, a layer deleted, a token added, a layer added.
    const editor = file.read(home);
    editor.renamePage(about, "Team page");
    editor.createTokens([{ name: "color-extra", type: "color", light: "#000" }]);
    new CanvasDoc(file.pages.get(about) as Y.Doc, { shell: file.shell, pageId: about }).deleteNodes([team]);
    editor.insertSpecs([{ type: "frame", name: "Extra", styles: { left: 900, top: 0 } }], {
      parentId: null,
      pageId: home,
    });

    const result = await restoreVersion("snapshots/f/2-0000000000000000.json", deps);
    expect(log).toEqual(["before", "shell", `page:${home}`, `page:${about}`]);
    expect(result).toMatchObject({ pages: [home, about], missing: [], before: { versionId: "v-before" } });
    expect(file.shell.pages().map((page) => page.name)).toEqual(["Home", "About"]);
    expect(file.shell.tokens().map((token) => token.name)).toEqual(["color-brand"]);
    expect(file.read(about).node(team)?.name).toBe("Team");
    expect(file.read(home).childIds(null, home)).toEqual([hero]);
    expect(file.maxOpen).toBe(1);
  });

  it("restores a whole-file snapshot from before the move, split into pages", async () => {
    const { doc, home, about, hero, team } = whole();
    doc.renamePage(about, "Old about");
    const snapshot = toSnapshot(doc);
    const { file, deps, log } = setup({ "snapshots/f/3-0000000000000000.json": { body: snapshot, manifest: false } });
    const result = await restoreVersion("snapshots/f/3-0000000000000000.json", deps);
    expect(log).toEqual(["before", "shell", `page:${home}`, `page:${about}`]);
    expect(result.pages).toEqual([home, about]);
    expect(file.shell.pages().map((page) => page.name)).toEqual(["Home", "Old about"]);
    expect(file.read(home).node(hero)?.name).toBe("Hero");
    expect(file.read(about).node(team)?.name).toBe("Team");
  });

  it("refuses a whole-file snapshot too big for the Worker before changing or saving anything", async () => {
    const { doc } = whole();
    const { deps, log } = setup({
      "snapshots/f/4-0000000000000000.json": { body: toSnapshot(doc), manifest: false, size: MAX_SNAPSHOT_BYTES + 1 },
    });
    const restoring = restoreVersion("snapshots/f/4-0000000000000000.json", deps);
    await expect(restoring).rejects.toBeInstanceOf(RestoreRefused);
    await expect(restoreVersion("snapshots/f/4-0000000000000000.json", deps)).rejects.toThrow(/too big to restore/);
    expect(log).toEqual([]);
  });

  it("says a version is gone, and skips a page whose snapshot is missing", async () => {
    const { deps } = setup({});
    await expect(restoreVersion("snapshots/f/5-0000000000000000.json", deps)).rejects.toThrow("That version is gone.");
    const missing = setup({});
    const shell = toShellSnapshot(missing.file.shell);
    const stored = {
      "snapshots/f/6-0000000000000000.json": {
        body: { format: 2, pages: shell.pages, tokens: shell.tokens, mains: shell.mains, pageKeys: {} },
        manifest: true,
      },
    };
    const result = await restoreVersion("snapshots/f/6-0000000000000000.json", {
      ...missing.deps,
      read: setup(stored).deps.read,
    });
    expect(result.missing).toEqual(shell.pages.map((page) => page.id));
  });
});
