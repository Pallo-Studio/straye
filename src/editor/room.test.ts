// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { Id } from "../../convex/_generated/dataModel";
import { type Room, useRoom } from "./room";

// useRoom opening a file: the shell and the open page's live docs. The Convex connections and IndexedDB are fakes:
// what matters here is which ones open, and when.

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
// One client for every render, as ConvexProvider gives.
const client = vi.hoisted(() => ({}));
vi.mock("convex/react", () => ({ useAction: () => memberPass, useConvex: () => client }));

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

// Presence needs Convex; here it does nothing.
vi.mock("~/lib/sync/convex-presence", () => ({
  ConvexPresence: class {
    others() {
      return 0;
    }
    async renew() {}
    destroy() {}
  },
}));

// A connection that is live as soon as it has a pass, and hands the shell a shell holding one page.
vi.mock("~/lib/sync/convex-connect", () => ({
  fetchDocState: async () => null,
  ConvexDocConnection: class {
    status = "connecting";
    synced = false;
    refused = null;
    private listeners = new Set<() => void>();
    private record: { url: string; destroyed: boolean } | null = null;
    constructor(_client: unknown, doc: Y.Doc, options: { doc: string; pass: () => Promise<{ token: string }> }) {
      void options.pass().then((pass) => {
        const record = { url: `${options.doc}?pass=${pass.token}`, destroyed: false };
        this.record = record;
        mocks.sockets.push(record);
        if (options.doc === "shell") {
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
    expect(live()).toEqual(["shell?pass=t", "p1?pass=t"]);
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
