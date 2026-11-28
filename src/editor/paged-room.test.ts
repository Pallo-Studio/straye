import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { fileOnServer, settle } from "./paged-fakes";
import { PAGE_CONNECTIONS, PagedRoom, pageStore, shellStore, WARM_DELAY_MS } from "./paged-room";

const nodesOf = (ydoc: Y.Doc | null) => ydoc?.getMap("nodes").size ?? 0;

describe("a paged file's rooms in the browser", () => {
  it("opens at once from a warmed shell and first page, with nothing from IndexedDB or the sockets yet", () => {
    const server = fileOnServer(3);
    const warm = {
      shell: Y.encodeStateAsUpdate(server.room("shell")),
      pages: new Map([["p1", Y.encodeStateAsUpdate(server.room("page:p1"))]]),
    };
    server.online = false;
    const room = new PagedRoom("f1", server.connect(), { warm });
    // Synchronously: the first page is open and drawn from the warmed state.
    expect(room.current).toBe("p1");
    expect(room.ready).toBe(true);
    expect(room.synced).toBe(false);
    expect(nodesOf(room.page("p1"))).toBe(1);
    room.destroy();
  });

  it("opens the shell, then its first page, and is ready once both are here", async () => {
    const server = fileOnServer(3);
    const room = new PagedRoom("f1", server.connect());
    expect(room.ready).toBe(false);
    expect(room.status).toBe("connecting");
    await settle();
    expect(room.current).toBe("p1");
    expect(room.ready).toBe(true);
    expect(room.synced).toBe(true);
    expect(room.status).toBe("connected");
    expect(nodesOf(room.page("p1"))).toBe(1);
    // The shell's socket and one page's: presence rides the shell's alone.
    expect(server.sockets.map((socket) => socket.target)).toEqual([{ kind: "shell" }, { kind: "page", pageId: "p1" }]);
    room.destroy();
  });

  it("says offline when either socket is down, and stays ready", async () => {
    const server = fileOnServer(2);
    const room = new PagedRoom("f1", server.connect());
    await settle();
    server.live({ kind: "page", pageId: "p1" })[0]?.close();
    expect(room.status).toBe("offline");
    expect(room.ready).toBe(true);
    room.destroy();
  });

  it(`keeps ${PAGE_CONNECTIONS} pages connected, the least recently used going first and never the open one`, async () => {
    const server = fileOnServer(5);
    const room = new PagedRoom("f1", server.connect());
    await settle();
    room.open("p2");
    room.open("p3");
    await settle();
    expect(room.pageIds().sort()).toEqual(["p1", "p2", "p3"]);
    // Back to p1: it was still connected, so its doc is there at once.
    room.open("p1");
    expect(nodesOf(room.page("p1"))).toBe(1);
    // A fourth page pushes out p2, the one used longest ago.
    room.open("p4");
    expect(room.pageIds().sort()).toEqual(["p1", "p3", "p4"]);
    expect(server.live({ kind: "page", pageId: "p2" })).toHaveLength(0);
    // Its state stayed, so it opens at once again with no socket or IndexedDB to wait on.
    server.online = false;
    server.httpOnline = false;
    room.open("p2");
    expect(nodesOf(room.page("p2"))).toBe(1);
    room.open("p4");
    server.online = true;
    server.httpOnline = null;
    // Hovering p5 fetches its state ahead of the click, without a socket that would hold up the open page's.
    room.preload("p5");
    await settle();
    expect(room.pageIds().sort()).toEqual(["p1", "p2", "p4"]);
    expect(server.live({ kind: "page", pageId: "p5" })).toHaveLength(0);
    // Hovered again with its state here: its doc is built now, still with no socket, and the click swaps it in.
    room.preload("p5");
    expect(room.pageIds()).not.toContain("p5");
    // The click shows it at once, and connects it in place of the page used longest ago.
    room.open("p5");
    expect(nodesOf(room.page("p5"))).toBe(1);
    expect(room.pageIds()).toContain("p4");
    expect(room.pageIds()).toHaveLength(PAGE_CONNECTIONS);
    room.destroy();
    expect(server.sockets.every((socket) => socket.destroyed)).toBe(true);
  });

  it("never lets go of a page holding edits its room hasn't had, and does once they are up", async () => {
    const server = fileOnServer(4);
    const room = new PagedRoom("f1", server.connect());
    await settle();
    room.open("p2");
    room.open("p3");
    await settle();
    const socketOf = (pageId: string) => server.live({ kind: "page", pageId })[0];
    for (const pageId of ["p1", "p2", "p3"]) socketOf(pageId)?.setUnsent(true);
    // A fourth page: every other one holds unsent edits, so all four stay connected.
    room.open("p4");
    await settle();
    expect(room.pageIds().sort()).toEqual(["p1", "p2", "p3", "p4"]);
    // p1's edits went up: it goes now, the least recently used of the ones free to go.
    socketOf("p1")?.setUnsent(false);
    expect(room.pageIds().sort()).toEqual(["p2", "p3", "p4"]);
    room.destroy();
  });

  it("loads from IndexedDB offline, and forgets no copy once the rooms answer", async () => {
    const server = fileOnServer(2);
    // A first visit, online, fills IndexedDB.
    const first = new PagedRoom("f1", server.connect());
    await settle();
    expect(server.stores.has(shellStore("f1"))).toBe(true);
    expect(server.stores.has(pageStore("f1", "p1"))).toBe(true);
    first.destroy();
    server.forgotten.length = 0;

    // Offline: ready from IndexedDB alone.
    server.online = false;
    const room = new PagedRoom("f1", server.connect());
    await settle();
    expect(room.ready).toBe(true);
    expect(room.synced).toBe(false);
    expect(room.status).toBe("connecting");
    expect(server.forgotten).toEqual([]);

    // Back online and synced: the local copies are kept.
    for (const socket of server.sockets) if (!socket.destroyed) socket.open();
    await settle();
    expect(room.synced).toBe(true);
    expect(server.forgotten).toEqual([]);
    room.open("p2");
    await settle();
    expect(server.forgotten).toEqual([]);
    room.destroy();
  });

  it("never forgets the old copy when the open fails", async () => {
    const server = fileOnServer(1);
    server.online = false;
    const room = new PagedRoom("f1", server.connect());
    await settle();
    expect(room.ready).toBe(false);
    expect(server.stateRequests).toEqual([]);
    for (const socket of server.sockets) socket.refused = "This file was deleted.";
    expect(room.refused).toBe("This file was deleted.");
    expect(server.forgotten).toEqual([]);
    room.destroy();
  });

  it("counts an empty IndexedDB copy as loaded only for a page the shell says is empty", async () => {
    const server = fileOnServer(3);
    server.shell().pageMetaMap.set("p2", { frames: [], fonts: [], usage: {}, nodeCount: 0, rev: 1 });
    const first = new PagedRoom("f1", server.connect());
    await settle();
    first.destroy();
    server.online = false;
    const room = new PagedRoom("f1", server.connect());
    await settle();
    // p2 was never opened here, and the shell says it is empty: it shows as empty rather than waiting.
    room.open("p2");
    await settle();
    expect(room.page("p2")).not.toBeNull();
    // p3 was never opened here either, but it has layers: nothing to show until its room answers.
    server.httpOnline = false;
    room.open("p3");
    await settle();
    expect(room.page("p3")).toBeNull();
    for (const socket of server.live({ kind: "page", pageId: "p3" })) socket.open();
    await settle();
    expect(nodesOf(room.page("p3"))).toBe(1);
    room.destroy();
  });

  it("rolls a page back to its room's copy when the room refuses a change", async () => {
    const server = fileOnServer(1);
    const rolled: string[] = [];
    const room = new PagedRoom("f1", server.connect(), { onPageRolledBack: (reason) => rolled.push(reason) });
    await settle();
    const before = room.page("p1");
    before?.getMap("nodes").set("rogue", new Y.Map());
    expect(server.stores.get(pageStore("f1", "p1"))?.getMap("nodes").has("rogue")).toBe(true);
    // The room refuses it (a viewer's edit): this copy and its IndexedDB go, and the room's is loaded again.
    server.room("page:p1").getMap("nodes").delete("rogue");
    const socket = server.live({ kind: "page", pageId: "p1" })[0];
    socket?.options.refused("Viewers can't edit.");
    await settle();
    expect(rolled).toEqual(["Viewers can't edit."]);
    const after = room.page("p1");
    expect(after).not.toBe(before);
    expect(after?.getMap("nodes").has("rogue")).toBe(false);
    expect(nodesOf(after)).toBe(1);
    room.destroy();
  });

  it("shows a page never opened here from its state over HTTP, before its socket answers", async () => {
    const server = fileOnServer(2);
    const room = new PagedRoom("f1", server.connect());
    await settle();
    // Sockets stall (a browser opens them one at a time per host); HTTP still answers.
    server.online = false;
    server.httpOnline = true;
    room.open("p2");
    await settle();
    expect(nodesOf(room.page("p2"))).toBe(1);
    expect(room.synced).toBe(false);
    // An edit made on the server meanwhile arrives once the socket opens.
    server.page("p2").insertSpecs([{ type: "frame", name: "Late", styles: { width: 10, height: 10 } }], {
      parentId: null,
      pageId: "p2",
    });
    // And an edit made here meanwhile reaches the room.
    room.page("p2")?.getMap("nodes").set("local", new Y.Map());
    for (const socket of server.live({ kind: "page", pageId: "p2" })) socket.open();
    await settle();
    expect(room.synced).toBe(true);
    expect(nodesOf(room.page("p2"))).toBe(3);
    expect(server.room("page:p2").getMap("nodes").has("local")).toBe(true);
    room.destroy();
  });

  it("fetches only the pages next to the open one, and the next ones along when another page opens", async () => {
    const server = fileOnServer(8);
    const room = new PagedRoom("f1", server.connect());
    await settle();
    expect(room.current).toBe("p1");
    await new Promise((resolve) => setTimeout(resolve, WARM_DELAY_MS + 20));
    await settle();
    expect(server.stateRequests).toEqual(["p2", "p3"]);
    room.open("p3");
    await settle();
    await new Promise((resolve) => setTimeout(resolve, WARM_DELAY_MS + 20));
    await settle();
    expect(server.stateRequests).toEqual(["p2", "p3", "p4", "p5"]);
    room.destroy();
  });

  it("fetches the pages either side once ready, nearest the open page first, so they open at once", async () => {
    const server = fileOnServer(5);
    server.shell().pageMetaMap.set("p5", { frames: [], fonts: [], usage: {}, nodeCount: 0, rev: 1 });
    const room = new PagedRoom("f1", server.connect(), { initialPage: "p3" });
    await settle();
    expect(room.current).toBe("p3");
    await new Promise((resolve) => setTimeout(resolve, WARM_DELAY_MS + 20));
    await settle();
    // p3 came by its socket; then its neighbours, then the rest. p5 too, though the shell says it is empty.
    expect(server.stateRequests).toEqual(["p2", "p4", "p1", "p5"]);
    expect(room.pageIds()).toEqual(["p3"]);
    server.online = false;
    server.httpOnline = false;
    room.open("p1");
    expect(nodesOf(room.page("p1"))).toBe(1);
    room.destroy();
  });
});
