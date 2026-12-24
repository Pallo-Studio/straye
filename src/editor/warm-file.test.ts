import { getFunctionName } from "convex/server";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { applyState, type DocState, type SyncClient } from "~/lib/sync/convex-connect";
import { fileOnServer } from "./paged-fakes";
import { forgetPrimedPasses, primeRoomPass } from "./room-pass";
import { takeWarmFile, warmFile } from "./warm-file";

// Hovering a file fetches its shell and first page into memory for the room to open from (warm-file.ts).

/** Convex's sync queries answering from a fake file: each doc a one-chunk snapshot with no updates after it. */
function syncClient(rooms: Map<string, Y.Doc>, asked: string[]): SyncClient {
  const state = (doc: string) =>
    Y.encodeStateAsUpdate(rooms.get(doc === "shell" ? "shell" : `page:${doc}`) ?? new Y.Doc());
  return {
    async query<T>(query: unknown, args: Record<string, unknown>): Promise<T> {
      const name = getFunctionName(query as never);
      if (name === "sync:open") {
        asked.push(args.doc as string);
        const snapshot = { rows: [state(args.doc as string).slice().buffer], count: 1, packed: false };
        return { gen: 1, upTo: 0, resumed: false, snapshot, updates: [], more: false } as T;
      }
      return { updates: [], more: false, gen: 1, upTo: 0 } as T;
    },
    mutation: async () => {
      throw new Error("not used");
    },
    watchQuery: () => {
      throw new Error("not used");
    },
    connectionState: () => ({ isWebSocketConnected: true }),
  };
}

const pass = { token: "t", expiresAt: Date.now() + 10 * 60_000, role: "editor" as const };

describe("warming a file ahead of opening it", () => {
  it("fetches the shell and its first page once, with the primed pass, for the room to take once", async () => {
    const server = fileOnServer(3);
    const asked: string[] = [];
    const mint = vi.fn(async () => pass);
    primeRoomPass("f1", mint);
    const client = syncClient(server.rooms, asked);
    await warmFile("f1", client, mint);
    await warmFile("f1", client, mint);
    expect(asked).toEqual(["shell", "p1"]);
    // The primed pass was read, not minted again.
    expect(mint).toHaveBeenCalledTimes(1);

    const warm = takeWarmFile("f1");
    expect([...(warm?.pages.keys() ?? [])]).toEqual(["p1"]);
    const page = new Y.Doc();
    applyState(page, warm?.pages.get("p1") as DocState);
    expect(page.getMap("nodes").size).toBe(1);
    expect(takeWarmFile("f1")).toBeNull();
  });

  it("never hands over a copy read for someone who has since signed out", async () => {
    const server = fileOnServer(1);
    await warmFile("f2", syncClient(server.rooms, []), async () => pass);
    forgetPrimedPasses();
    expect(takeWarmFile("f2")).toBeNull();
  });
});
