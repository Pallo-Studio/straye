import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import * as Y from "yjs";
import { pageWork } from "./page-work";
import { type Peer, Presence } from "./presence";
import { EditorStore } from "./store";

const agent = (id: string, nodeIds: string[], name = id): Peer => ({
  clientId: Number(id) || 1,
  state: { user: { id, name, color: "#8B5CF6", kind: "agent" }, working: { nodeIds } },
});

describe("page work indicators", () => {
  it("groups explicit work across pages and deduplicates an agent's nodes and connections", () => {
    const pages: Record<string, string> = { a: "landing", b: "landing", c: "components" };
    const result = pageWork(
      [agent("1", ["a", "b", "missing"], "Codex"), agent("1", ["a"], "Codex"), agent("2", ["b", "c"], "Assistant")],
      (id) => pages[id],
    );
    expect([...result]).toEqual([
      ["landing", "Assistant, Codex are working on this page"],
      ["components", "Assistant is working on this page"],
    ]);
  });

  it("does not mistake a person's selection or an idle agent's page for work", () => {
    const person = agent("person", ["a"]);
    person.state.user.kind = "person";
    const idle = agent("idle", []);
    idle.state.page = "landing";
    expect(pageWork([person, idle], () => "landing").size).toBe(0);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("follows live work, node moves, completion and expired awareness for viewers too", async () => {
    vi.stubGlobal("window", new EventTarget());
    const ydoc = new Y.Doc();
    const store = new EditorStore(ydoc, { readOnly: true });
    const first = store.doc.ensurePage();
    const second = store.doc.createPage("Other");
    const node = store.doc.createNode({ type: "frame", name: "Working board" }, { parentId: null, pageId: first });
    const awareness = new Awareness(ydoc);
    const remoteDoc = new Y.Doc();
    const remote = new Awareness(remoteDoc);
    const presence = new Presence(store, awareness, { id: "viewer", name: "Viewer", color: "blue", kind: "person" });
    presence.attach();
    const send = (ids: string[]) => {
      remote.setLocalState(agent("agent", ids, "Codex").state);
      applyAwarenessUpdate(awareness, encodeAwarenessUpdate(remote, [remote.clientID]), "remote");
    };
    try {
      send([node]);
      expect(presence.pageWork.get(first)).toBe("Codex is working on this page");
      store.doc.moveNodes([node], { parentId: null, pageId: second });
      await Promise.resolve();
      expect(presence.pageWork.has(first)).toBe(false);
      expect(presence.pageWork.has(second)).toBe(true);
      send([]);
      expect(presence.pageWork.size).toBe(0);
      send([node]);
      removeAwarenessStates(awareness, [remote.clientID], "timeout");
      expect(presence.pageWork.size).toBe(0);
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
