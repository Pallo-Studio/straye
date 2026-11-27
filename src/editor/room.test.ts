// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { Id } from "../../convex/_generated/dataModel";
import { fetchPageState, type Room, useRoom } from "./room";

// useRoom opening a file: the shell and the open page's room. The sockets and IndexedDB are fakes: what matters here
// is which ones open, and when.

type FakePass = { token: string; expiresAt: number; role: "editor" };

// The shell model alone: the rest of @straye/doc loads paper.js, which needs a canvas happy-dom can't give.
vi.mock("@straye/doc", async () => ({ ShellDoc: (await import("../../packages/doc/src/shell")).ShellDoc }));

const mocks = vi.hoisted(() => ({
  /** Resolves the next pass the room asks for. */
  pass: null as null | ((pass: FakePass) => void),
  asked: 0,
  sockets: [] as { url: string; destroyed: boolean }[],
  stores: [] as string[],
  cleared: [] as string[],
}));

// One action for every render, as Convex gives.
const memberPass = vi.hoisted(() => () => {
  mocks.asked++;
  return new Promise<FakePass>((resolve) => {
    mocks.pass = resolve;
  });
});
vi.mock("convex/react", () => ({ useAction: () => memberPass }));

vi.mock("y-indexeddb", () => ({
  IndexeddbPersistence: class {
    whenSynced = Promise.resolve();
    constructor(name: string) {
      mocks.stores.push(name);
    }
    async destroy() {}
    async clearData() {}
  },
  clearDocument: async (name: string) => {
    mocks.cleared.push(name);
  },
}));

// A socket that connects as soon as it has a pass, and hands a shell socket a shell holding one page.
vi.mock("~/lib/sync/provider", () => ({
  RoomProvider: class {
    status = "connecting";
    synced = false;
    refused = null;
    private listeners = new Set<() => void>();
    private record: { url: string; destroyed: boolean } | null = null;
    constructor(doc: Y.Doc, options: { url: (token: string) => string; pass: () => Promise<{ token: string }> }) {
      void options.pass().then((pass) => {
        const record = { url: options.url(pass.token), destroyed: false };
        this.record = record;
        mocks.sockets.push(record);
        if (record.url.includes("/shell")) {
          const page = new Y.Map<string>();
          page.set("id", "p1");
          page.set("name", "Page 1");
          page.set("background", "");
          doc.getArray("pages").push([page]);
        }
        this.status = "connected";
        this.synced = true;
        for (const listener of this.listeners) listener();
      });
    }
    subscribe(listener: () => void) {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    }
    async renew() {}
    destroy() {
      if (this.record) this.record.destroyed = true;
    }
  },
}));

let host: HTMLDivElement;
let root: Root;
let room: Room | null = null;

function Harness() {
  room = useRoom("f1" as Id<"files">);
  return null;
}

const pass = (): FakePass => ({ token: "t", expiresAt: Date.now() + 600_000, role: "editor" });

/** Resolves the pending pass request, and lets everything that follows settle. */
async function answer(next: FakePass) {
  await act(async () => {
    mocks.pass?.(next);
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mount() {
  await act(async () => {
    root.render(createElement(Harness));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const live = () => mocks.sockets.filter((socket) => !socket.destroyed).map((socket) => socket.url);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.pass = null;
  mocks.asked = 0;
  mocks.sockets = [];
  mocks.stores = [];
  mocks.cleared = [];
  room = null;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("useRoom", () => {
  it("opens a file's shell and its first page once its pass arrives", async () => {
    await mount();
    // The shell's local copy loads at once; the sockets wait for the pass.
    expect(mocks.stores).toEqual(["straye-shell-f1"]);
    expect(live()).toEqual([]);
    expect(room?.paged).not.toBeNull();
    await answer(pass());
    expect(live()).toEqual([
      "ws://localhost:3000/api/rooms/f1/shell?token=t&page=",
      "ws://localhost:3000/api/rooms/f1/pages/p1?token=t",
    ]);
    expect(mocks.stores).toEqual(["straye-shell-f1", "straye-page-f1-p1"]);
    expect(room?.ready).toBe(true);
    expect(room?.synced).toBe(true);
    expect(room?.status).toBe("connected");
    expect(room?.ydoc).toBe(room?.paged?.shell.ydoc);
    expect(room?.awareness?.doc).toBe(room?.paged?.shell.ydoc);
    expect(mocks.asked).toBe(1);
    expect(mocks.cleared).toEqual([]);
  });
});

describe("fetching a page's state over HTTP", () => {
  afterEach(() => vi.unstubAllGlobals());
  const pass = async () => ({ token: "t" });

  it("tries a failed request once more, with a time limit on each", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    let calls = 0;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      signals.push(init.signal);
      calls++;
      if (calls === 1) throw new TypeError("network");
      return new Response(new Uint8Array([1, 2, 3]));
    });
    expect(await fetchPageState("f1", "p1", pass)).toEqual(new Uint8Array([1, 2, 3]));
    expect(calls).toBe(2);
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
  });

  it("gives up after the second failure, and asks nothing once the file closed", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      throw new TypeError("network");
    });
    await expect(fetchPageState("f1", "p1", pass)).rejects.toThrow("network");
    expect(calls).toBe(2);
    const closed = new AbortController();
    closed.abort();
    await expect(fetchPageState("f1", "p1", pass, closed.signal)).rejects.toThrow();
    expect(calls).toBe(2);
  });
});
