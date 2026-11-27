import { describe, expect, it } from "vitest";
import {
  countEdit,
  IDLE_UNLOAD_MS,
  idleAction,
  mergeEdits,
  PUBLISH_MAX_WAIT_MS,
  PUBLISH_QUIET_MS,
  publishDueAt,
} from "./page-publish";

describe("publishing a page to its shell", () => {
  it("waits for a second of quiet, each edit pushing it back", () => {
    expect(publishDueAt({ now: 1_000, pendingSince: null })).toBe(1_000 + PUBLISH_QUIET_MS);
    expect(publishDueAt({ now: 1_500, pendingSince: 1_000 })).toBe(1_500 + PUBLISH_QUIET_MS);
  });

  it("never waits longer than the max after the first edit, however busy the page", () => {
    let due = 0;
    for (let now = 0; now <= 20_000; now += 200) due = publishDueAt({ now, pendingSince: 0 });
    expect(due).toBe(PUBLISH_MAX_WAIT_MS);
  });

  it("counts edits by person, signed or not, for the next version", () => {
    let counts = countEdit({}, "user1");
    counts = countEdit(counts, "user1");
    counts = countEdit(counts, null);
    expect(counts).toEqual({ user1: 2, "": 1 });
    expect(mergeEdits(counts, { user2: 1, user1: 3 })).toEqual({ user1: 5, "": 1, user2: 1 });
  });
});

describe("letting go of a page's doc", () => {
  const state = { loaded: true, sockets: 0, busy: 0, lastLeftAt: null, now: 100_000 };

  it("keeps it while anyone is on the page or an RPC runs", () => {
    expect(idleAction({ ...state, sockets: 1 })).toEqual({ kind: "keep" });
    expect(idleAction({ ...state, busy: 1 })).toEqual({ kind: "keep" });
    expect(idleAction({ ...state, loaded: false })).toEqual({ kind: "keep" });
  });

  it("drops it straight after an RPC when nobody was ever on the page", () => {
    expect(idleAction(state)).toEqual({ kind: "unload" });
  });

  it("drops it a minute after the last socket left, and not before", () => {
    const left = state.now - 10_000;
    expect(idleAction({ ...state, lastLeftAt: left })).toEqual({ kind: "later", at: left + IDLE_UNLOAD_MS });
    expect(idleAction({ ...state, lastLeftAt: state.now - IDLE_UNLOAD_MS })).toEqual({ kind: "unload" });
  });
});
