import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import type { PresenceState } from "~/lib/sync/presence-wire";
import { Presence } from "./presence";
import { EditorStore } from "./store";

describe("presence", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps others' work the same while only their pointers and viewports move", () => {
    vi.stubGlobal("window", new EventTarget());
    const ydoc = new Y.Doc();
    const store = new EditorStore(ydoc, { readOnly: true });
    const awareness = new Awareness(ydoc);
    const remoteDoc = new Y.Doc();
    const remote = new Awareness(remoteDoc);
    const presence = new Presence(store, awareness, { id: "viewer", name: "Viewer", color: "blue", kind: "person" });
    presence.attach();
    const send = (state: PresenceState) => {
      remote.setLocalState(state);
      applyAwarenessUpdate(awareness, encodeAwarenessUpdate(remote, [remote.clientID]), "remote");
    };
    const user = { id: "other", name: "Other", color: "#22C55E", kind: "person" } as const;
    try {
      send({ user, selection: ["a"], cursor: { x: 1, y: 1 } });
      const work = presence.work;
      expect(work).toEqual([{ clientId: remote.clientID, state: { user, selection: ["a"] } }]);
      send({ user, selection: ["a"], cursor: { x: 2, y: 5 }, viewport: { x: 0, y: 0, width: 10, height: 10 } });
      // The peers changed (the canvas draws the cursor from them); the work didn't.
      expect(presence.peers[0]?.state.cursor).toEqual({ x: 2, y: 5 });
      expect(presence.work).toBe(work);
      send({ user, selection: ["b"], cursor: { x: 2, y: 5 } });
      expect(presence.work).not.toBe(work);
      expect(presence.work[0]?.state.selection).toEqual(["b"]);
    } finally {
      presence.detach();
      awareness.destroy();
      remote.destroy();
      store.detach();
      ydoc.destroy();
      remoteDoc.destroy();
    }
  });
});
