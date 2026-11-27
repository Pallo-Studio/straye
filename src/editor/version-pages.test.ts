import { toPageSnapshot, toShellSnapshot, type VersionManifest } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { fileOnServer, settle } from "./paged-fakes";
import { EditorStore } from "./store";
import { VersionPages } from "./version-pages";

describe("previewing a version of a paged file", () => {
  it("opens the page being looked at from the version, and loads another only when it is opened", async () => {
    const server = fileOnServer(3);
    const shell = toShellSnapshot(server.shell());
    const manifest: VersionManifest = {
      format: 2,
      pages: shell.pages,
      tokens: shell.tokens,
      mains: shell.mains,
      pageKeys: Object.fromEntries(shell.pages.map((page) => [page.id, `key-${page.id}`])),
    };
    const fetched: string[] = [];
    const source = new VersionPages(
      manifest,
      async (pageId) => {
        fetched.push(pageId);
        return toPageSnapshot(server.page(pageId), pageId);
      },
      "p2",
    );
    const store = new EditorStore(null, { readOnly: true, source });
    store.attach();
    await settle();
    expect(fetched).toEqual(["p2"]);
    expect(store.view.pageId).toBe("p2");
    expect(store.childIds(null, "p2").map((id) => store.node(id)?.name)).toEqual(["Frame 2"]);
    expect(store.pages().map((page) => page.name)).toEqual(["Page 1", "Page 2", "Page 3"]);

    store.setPage("p3");
    await settle();
    expect(fetched).toEqual(["p2", "p3"]);
    expect(store.childIds(null, "p3").map((id) => store.node(id)?.name)).toEqual(["Frame 3"]);
    store.detach();
  });
});
