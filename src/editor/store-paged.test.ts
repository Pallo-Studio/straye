import {
  buildLibrary,
  CanvasDoc,
  catchUpRenames,
  createComponent,
  createInstance,
  detachInstancesOf,
  droppedLibraryRefs,
  publishPage,
  recordRename,
  removeLibrary,
} from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { deleteSelection } from "./actions";
import { fileOnServer, settle } from "./paged-fakes";
import { PagedRoom } from "./paged-room";
import { deletePage, detachAcrossPages, moveNodesToPage, pagesUsingMains } from "./pages";
import { EditorStore } from "./store";
import type { UndoCoordinator } from "./undo";

/** A paged file open in an editor store, on the fake server's rooms. */
async function open(pages = 3) {
  const server = fileOnServer(pages);
  const room = new PagedRoom("f1", server.connect());
  await settle();
  const store = new EditorStore(null, { readOnly: false, source: room });
  store.attach();
  await settle();
  const names = (pageId: string) => store.childIds(null, pageId).map((id) => store.node(id)?.name);
  const serverNames = (pageId: string) =>
    server
      .page(pageId)
      .childIds(null, pageId)
      .map((id) => server.page(pageId).node(id)?.name);
  return { server, room, store, names, serverNames };
}

describe("the editor's store on a file stored per page", () => {
  it("shows the open page's doc, and swaps in another page's when the page changes", async () => {
    const { store, names } = await open();
    expect(store.view.pageId).toBe("p1");
    expect(store.view.pageLoading).toBe(false);
    expect(store.pages().map((page) => page.id)).toEqual(["p1", "p2", "p3"]);
    expect(names("p1")).toEqual(["Frame 1"]);
    const first = store.doc;

    store.setPage("p2");
    // Not connected yet: a blank page that refuses edits until the room answers.
    expect(store.view.pageLoading).toBe(true);
    expect(store.doc).not.toBe(first);
    expect(store.edit((doc) => doc.createArtboard("p2"))).toBeUndefined();
    await settle();
    expect(store.view.pageLoading).toBe(false);
    expect(store.doc.pageId).toBe("p2");
    expect(names("p2")).toEqual(["Frame 2"]);
    // The cache holds the open page alone.
    expect(names("p1")).toEqual([]);

    // Back to p1: still connected, so its doc (the same one) is there at once.
    store.setPage("p1");
    expect(store.view.pageLoading).toBe(false);
    expect(store.doc).toBe(first);
    expect(names("p1")).toEqual(["Frame 1"]);
    store.detach();
  });

  it("keeps artboards' pictures over a page switch, except on a page edited while it was away", async () => {
    const { server, store } = await open();
    /** What a picture of the page's artboard is kept by (canvas/bitmaps.ts key). */
    const look = () => {
      const [id] = store.childIds(null);
      return `${id} ${store.layout.version(id as string)}:${store.layout.epoch}`;
    };
    const first = look();
    store.setPage("p2");
    await settle();
    const second = look();
    store.setPage("p1");
    expect(look()).toBe(first);
    store.setPage("p2");
    expect(look()).toBe(second);
    // Someone edits p1 while p2 is open here: its picture is drawn again, and p2's stays.
    const page = server.page("p1");
    page.updateStyles(page.childIds(null, "p1")[0] as string, { width: "777px" });
    await settle();
    store.setPage("p1");
    expect(store.node(store.childIds(null)[0])?.styles.width).toBe("777px");
    expect(look()).not.toBe(first);
    store.setPage("p2");
    expect(look()).toBe(second);
    store.detach();
  });

  it("keeps no box read from the previous page's layers while a page switch is still being drawn", async () => {
    const { store } = await open();
    const dom = fakeCanvas(store);
    // p2 loaded once already, so the switch shows it at once.
    store.setPage("p2");
    await settle();
    store.setPage("p1");
    dom.draw("p1");
    const frame1 = store.childIds(null, "p1")[0] as string;

    store.setPage("p2");
    // What the board plan does on the switch, before React has drawn the new page: p1's layers are still mounted.
    store.rect(frame1);
    await settle();
    dom.draw("p2");
    // p1's frame isn't on the page any more, so nothing (an agent's working outline, say) is drawn for it.
    expect(store.rect(frame1)).toBeNull();
    expect(store.rect(store.childIds(null, "p2")[0] as string)).not.toBeNull();
    store.detach();
  });

  it("shows only the last page's layers after 20 page switches in a row, however far drawing lagged", async () => {
    const { store } = await open(4);
    const dom = fakeCanvas(store);
    await settle();
    const pages = ["p1", "p2", "p3", "p4"];
    // Each page loaded once, so every switch after is instant.
    for (const pageId of pages) {
      store.setPage(pageId);
      await settle();
    }
    const ids = new Map(pages.map((pageId) => [pageId, store.childIds(null, pageId).slice()]));
    for (const pageId of pages) {
      store.setPage(pageId);
      ids.set(pageId, store.childIds(null, pageId).slice());
    }
    dom.draw("p1");
    let drawn = "p1";
    for (let i = 0; i < 20; i++) {
      const pageId = pages[(i * 3 + 1) % pages.length] as string;
      store.setPage(pageId);
      // The page drawn last is still on screen; its layers are read before React catches up, now and then.
      for (const id of ids.get(drawn) ?? []) store.rect(id);
      if (i % 3 === 0) {
        dom.draw(pageId);
        drawn = pageId;
      }
    }
    await settle();
    const last = store.view.pageId;
    dom.draw(last);
    for (const [pageId, list] of ids)
      for (const id of list) expect(store.rect(id) !== null, `${pageId}'s ${id} on ${last}`).toBe(pageId === last);
    store.detach();
  });

  it("writes the open page's edits to its room and the page list to the shell's", async () => {
    const { server, store, serverNames } = await open();
    store.edit((doc) => doc.createArtboard("p1", { name: "Added" }));
    store.edit((doc) => doc.renamePage("p1", "Home"));
    await settle();
    expect(serverNames("p1")).toEqual(["Frame 1", "Added"]);
    expect(server.shell().pages()[0]?.name).toBe("Home");
    // Another page's room never saw the edit.
    expect(serverNames("p2")).toEqual(["Frame 2"]);
    store.detach();
  });

  it("undoes the last change across the shell and every loaded page, in order", async () => {
    const { server, store, serverNames } = await open();
    store.edit((doc) => doc.createArtboard("p1", { name: "One" }));
    store.checkpoint();
    store.edit((doc) => doc.renamePage("p2", "Renamed"));
    store.checkpoint();
    store.setPage("p2");
    await settle();
    store.edit((doc) => doc.createArtboard("p2", { name: "Two" }));
    store.checkpoint();
    await settle();
    expect(serverNames("p2")).toEqual(["Frame 2", "Two"]);

    store.undo.undo();
    await settle();
    expect(serverNames("p2")).toEqual(["Frame 2"]);
    expect(server.shell().pages()[1]?.name).toBe("Renamed");
    store.undo.undo();
    await settle();
    expect(server.shell().pages()[1]?.name).toBe("Page 2");
    // p1 isn't open, but it is still loaded: its change undoes too.
    store.undo.undo();
    await settle();
    expect(serverNames("p1")).toEqual(["Frame 1"]);
    store.undo.redo();
    await settle();
    expect(serverNames("p1")).toEqual(["Frame 1", "One"]);
    store.detach();
  });

  it("moves layers to another page as one undo step, and a second move changes nothing", async () => {
    const { store, serverNames } = await open();
    const [frame] = store.childIds(null, "p1") as [string];
    await moveNodesToPage(store, [frame], "p3");
    await settle();
    expect(serverNames("p1")).toEqual([]);
    expect(serverNames("p3")).toEqual(["Frame 3", "Frame 1"]);
    // Same id on the target page.
    expect((await store.loadPage("p3")).rawNode(frame)?.name).toBe("Frame 1");

    await moveNodesToPage(store, [frame], "p3");
    await settle();
    expect(serverNames("p3")).toEqual(["Frame 3", "Frame 1"]);

    store.undo.undo();
    await settle();
    expect(serverNames("p1")).toEqual(["Frame 1"]);
    expect(serverNames("p3")).toEqual(["Frame 3"]);
    store.detach();
  });

  it("deletes a page by taking it off the shell's list, and undo brings it back whole", async () => {
    const { server, store, serverNames } = await open();
    deletePage(store, "p2");
    await settle();
    expect(
      server
        .shell()
        .pages()
        .map((page) => page.id),
    ).toEqual(["p1", "p3"]);
    // Its room keeps the layers.
    expect(serverNames("p2")).toEqual(["Frame 2"]);
    store.undo.undo();
    await settle();
    expect(
      server
        .shell()
        .pages()
        .map((page) => page.id),
    ).toEqual(["p1", "p2", "p3"]);
    store.detach();
  });

  it("goes to another page when the open one is deleted", async () => {
    const { store, names } = await open();
    deletePage(store, "p1");
    await settle();
    expect(store.view.pageId).toBe("p2");
    expect(names("p2")).toEqual(["Frame 2"]);
    store.detach();
  });

  it("detaches instances on other pages before deleting the main they use", async () => {
    const server = fileOnServer(3);
    const shell = server.shell();
    const components = server.page("p3");
    const [main] = components.insertSpecs(
      [{ type: "frame", name: "Button", children: [{ type: "text", name: "Label", text: "Buy" }] }],
      { parentId: null, pageId: "p3" },
    ) as [string];
    createComponent(components, [main]);
    publishPage(shell, components, "p3");
    const home = server.page("p1");
    const instance = createInstance(home, main, { parentId: null, pageId: "p1" });
    publishPage(shell, home, "p1");
    const room = new PagedRoom("f1", server.connect(), { initialPage: "p3" });
    await settle();
    const store = new EditorStore(null, { readOnly: false, source: room });
    store.attach();
    await settle();
    expect(store.view.pageId).toBe("p3");
    expect(pagesUsingMains(store, [main])).toEqual(["p1"]);

    store.select([main]);
    deleteSelection(store);
    await settle();
    expect(server.page("p3").rawNode(main)).toBeNull();
    // Home's instance became plain layers that still say what it showed.
    const detached = server.page("p1").rawNode(instance);
    expect(detached?.instance).toBeUndefined();
    expect(
      server
        .page("p1")
        .childIds(instance)
        .map((id) => server.page("p1").node(id)?.text),
    ).toEqual(["Buy"]);
    store.detach();
  });

  it("catches a page up on token renames made elsewhere when it opens, as nobody's undo step", async () => {
    const { server, store } = await open();
    const page = server.page("p2");
    const [frame] = page.childIds(null, "p2") as [string];
    page.updateStyles(frame, { backgroundColor: "var(--color-old)" });
    recordRename(server.shell(), "color-old", "color-new");
    await settle();
    store.setPage("p2");
    await settle();
    expect(store.node(frame)?.styles.backgroundColor).toBe("var(--color-new)");
    expect((store.undo as UndoCoordinator).canUndo).toBe(false);
    store.detach();
  });

  describe("moves a page's transform CSS into the fields when it opens", () => {
    /** A file whose first page's frame still holds a rotate() string written before the fields existed. */
    function legacyFile() {
      const server = fileOnServer(2);
      const page = server.page("p1");
      const [frame] = page.childIds(null, "p1") as [string];
      // Straight into the map: updateStyles would lift it into the fields itself.
      ((page.nodesMap.get(frame) as Y.Map<unknown>).get("styles") as Y.Map<string>).set("transform", "rotate(30deg)");
      return { server, frame, stored: () => server.page("p1").node(frame) };
    }

    async function openAs(server: ReturnType<typeof fileOnServer>, readOnly: boolean, built: "after" | "before") {
      const room = new PagedRoom("f1", server.connect());
      // The editor is made once the room is ready (routes/file.$fileId.tsx), so the open page is usually loaded first.
      if (built === "after") await settle();
      const store = new EditorStore(null, { readOnly, source: room });
      store.attach();
      await settle();
      return store;
    }

    for (const built of ["after", "before"] as const)
      it(`for an editor, with the store made ${built} the page loaded, as nobody's undo step`, async () => {
        const { server, frame, stored } = legacyFile();
        const store = await openAs(server, false, built);
        expect(store.node(frame)?.styles.transform).toBeUndefined();
        expect(store.node(frame)?.transform).toEqual({ rotate: 30 });
        // Synced to the page's room like any edit.
        expect(stored()?.styles.transform).toBeUndefined();
        expect(stored()?.transform).toEqual({ rotate: 30 });
        expect((store.undo as UndoCoordinator).canUndo).toBe(false);
        store.detach();
      });

    it("never for a viewer, and once they can edit, then", async () => {
      const { server, stored } = legacyFile();
      const store = await openAs(server, true, "after");
      expect(stored()?.styles.transform).toBe("rotate(30deg)");
      expect(stored()?.transform).toBeUndefined();
      store.set({ readOnly: false });
      await settle();
      expect(stored()?.transform).toEqual({ rotate: 30 });
      expect((store.undo as UndoCoordinator).canUndo).toBe(false);
      store.detach();
    });

    it("once per page in a session", async () => {
      const { server, frame } = legacyFile();
      const store = await openAs(server, false, "after");
      const styles = (store.doc.nodesMap.get(frame) as Y.Map<unknown>).get("styles") as Y.Map<string>;
      // A string a client without the fields writes later stays until something writes to that layer.
      styles.set("transform", "rotate(45deg)");
      store.set({ readOnly: true });
      store.set({ readOnly: false });
      store.setPage("p2");
      await settle();
      store.setPage("p1");
      await settle();
      expect(store.node(frame)?.styles.transform).toBe("rotate(45deg)");
      store.detach();
    });
  });

  it("undoes a token rename on the log too: the inverse goes on it, so pages not open follow the undo", async () => {
    const { server, store } = await open();
    store.edit((doc) => doc.createTokens([{ name: "color-a", type: "color", light: "#111111" }]));
    const [own] = store.childIds(null, "p1") as [string];
    store.edit((doc) => doc.updateStyles(own, { backgroundColor: "var(--color-a)" }));
    const other = server.page("p2");
    const [elsewhere] = other.childIds(null, "p2") as [string];
    other.updateStyles(elsewhere, { backgroundColor: "var(--color-a)" });
    store.checkpoint();
    await settle();

    store.edit((doc) => doc.setTokens([{ name: "color-a", rename: "color-b" }]));
    store.checkpoint();
    await settle();
    const log = () =>
      server
        .shell()
        .renames()
        .map((entry) => `${entry.from}>${entry.to}`);
    expect(log()).toEqual(["color-a>color-b"]);
    expect(store.node(own)?.styles.backgroundColor).toBe("var(--color-b)");

    store.undo.undo();
    await settle();
    expect(store.tokens().map((token) => token.name)).toEqual(["color-a"]);
    expect(store.node(own)?.styles.backgroundColor).toBe("var(--color-a)");
    expect(log()).toEqual(["color-a>color-b", "color-b>color-a"]);
    // The page that isn't open catches up on both and ends where it started; the open one owes nothing.
    catchUpRenames(server.page("p2"));
    expect(server.page("p2").node(elsewhere)?.styles.backgroundColor).toBe("var(--color-a)");
    expect(catchUpRenames(await store.loadPage("p1"))).toBe(0);

    store.undo.redo();
    await settle();
    expect(log()).toEqual(["color-a>color-b", "color-b>color-a", "color-a>color-b"]);
    catchUpRenames(server.page("p2"));
    expect(server.page("p2").node(elsewhere)?.styles.backgroundColor).toBe("var(--color-b)");
    expect(store.node(own)?.styles.backgroundColor).toBe("var(--color-b)");
    store.detach();
  });

  it("detaches a library's instances on every other page before it goes: loaded pages here, the rest on the server", async () => {
    const lib = new CanvasDoc(new Y.Doc(), { origin: "lib" });
    const libPage = lib.ensurePage();
    const [libMain] = lib.insertSpecs(
      [{ type: "frame", name: "Chip", children: [{ type: "text", name: "Label", text: "New" }] }],
      { parentId: null, pageId: libPage },
    ) as [string];
    createComponent(lib, [libMain]);
    const copy = buildLibrary(lib, { fileId: "kit", name: "Kit", version: 1, publishedAt: 1 });
    const ref = `kit:${libMain}`;

    const server = fileOnServer(3);
    const shell = server.shell();
    shell.librariesMap.set("kit", copy);
    const instances: Record<string, string> = {};
    for (const pageId of ["p1", "p2", "p3"]) {
      const page = server.page(pageId);
      instances[pageId] = createInstance(page, ref, { parentId: null, pageId });
      publishPage(shell, page, pageId);
    }
    const room = new PagedRoom("f1", server.connect());
    await settle();
    const store = new EditorStore(null, { readOnly: false, source: room });
    store.attach();
    await settle();
    await store.loadPage("p3");
    await settle();

    const asked: { pageIds: string[]; refs: string[] }[] = [];
    await detachAcrossPages(store, droppedLibraryRefs(copy, null), async (pageIds, refs) => {
      asked.push({ pageIds, refs });
      for (const pageId of pageIds) detachInstancesOf(server.page(pageId), refs);
    });
    await settle();
    // p3 was loaded here; p2 wasn't, so its room did it; p1 is open and detaches in removeLibrary itself.
    expect(asked).toEqual([{ pageIds: ["p2"], refs: [ref] }]);
    expect(server.page("p3").rawNode(instances.p3 as string)?.instance).toBeUndefined();
    expect(server.page("p2").rawNode(instances.p2 as string)?.instance).toBeUndefined();
    expect(server.page("p1").rawNode(instances.p1 as string)?.instance).toBeTruthy();
    store.edit((doc) => removeLibrary(doc, "kit"));
    await settle();
    expect(server.page("p1").rawNode(instances.p1 as string)?.instance).toBeUndefined();
    expect(
      server
        .page("p2")
        .childIds(instances.p2 as string)
        .map((id) => server.page("p2").node(id)?.text),
    ).toEqual(["New"]);
    store.detach();
  });

  it("follows other people's changes to the shell: pages, and mains on other pages its instances draw", async () => {
    const server = fileOnServer(3);
    const shell = server.shell();
    const components = server.page("p3");
    const [main] = components.insertSpecs(
      [{ type: "frame", name: "Button", children: [{ type: "text", name: "Label", text: "Buy" }] }],
      { parentId: null, pageId: "p3" },
    ) as [string];
    createComponent(components, [main]);
    const [label] = components.childIds(main) as [string];
    publishPage(shell, components, "p3");
    const home = server.page("p1");
    const instance = createInstance(home, main, { parentId: null, pageId: "p1" });
    const room = new PagedRoom("f1", server.connect());
    await settle();
    const store = new EditorStore(null, { readOnly: false, source: room });
    store.attach();
    await settle();
    const drawn = () => store.node(store.childIds(instance)[0])?.text;
    expect(drawn()).toBe("Buy");

    // Someone edits the main on its own page; its room republishes it to the shell.
    components.setText(label, "Order");
    publishPage(shell, components, "p3");
    shell.pagesArray.get(0).set("name", "Cover");
    await settle();
    expect(drawn()).toBe("Order");
    expect(store.pages()[0]?.name).toBe("Cover");
    store.detach();
  });
});

/**
 * Stands in for the canvas's DOM: `draw` mounts a page's top-level layers in a row (and takes the previous page's
 * down, as React does once it has drawn the new page). They are measured, as the store does for layers the model
 * can't place.
 */
function fakeCanvas(store: EditorStore) {
  const box = (left: number) => ({ left, top: 0, width: 100, height: 100 });
  store.viewport = { getBoundingClientRect: () => box(0) } as unknown as HTMLElement;
  return {
    draw(pageId: string) {
      store.elements.clear();
      store.childIds(null, pageId).forEach((id, index) => {
        const element = { isConnected: true, offsetParent: {}, getBoundingClientRect: () => box(500 + index * 200) };
        store.elements.set(id, element as unknown as HTMLElement);
      });
    },
  };
}
