import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { UndoCoordinator } from "./undo";

const ORIGIN = { editor: true };
const CAPTURE = 400;

/** Two docs (a shell and a page, say), each with its own manager, in one coordinator. */
function setup() {
  const coordinator = new UndoCoordinator({ captureTimeout: CAPTURE });
  const docs = ["shell", "page"].map((name) => {
    const ydoc = new Y.Doc();
    const map = ydoc.getMap<number>(name);
    const manager = new Y.UndoManager([map], { trackedOrigins: new Set([ORIGIN]), captureTimeout: CAPTURE });
    coordinator.add(manager);
    return { ydoc, map, manager };
  });
  const [shell, page] = docs as [(typeof docs)[0], (typeof docs)[0]];
  const write = (doc: typeof shell, key: string, value: number) =>
    doc.ydoc.transact(() => doc.map.set(key, value), ORIGIN);
  // The next change starts a new step, as one made after the capture window would.
  const later = () => coordinator.stopCapturing();
  const state = () => ({ shell: shell.map.toJSON(), page: page.map.toJSON() });
  return { coordinator, shell, page, write, later, state };
}

describe("one undo order across a paged file's docs", () => {
  it("undoes the last change whichever doc it was in, and redoes in the same order", () => {
    const { coordinator, shell, page, write, later, state } = setup();
    write(page, "a", 1);
    later();
    write(shell, "token", 1);
    later();
    write(page, "b", 1);
    coordinator.undo();
    expect(state()).toEqual({ shell: { token: 1 }, page: { a: 1 } });
    coordinator.undo();
    expect(state()).toEqual({ shell: {}, page: { a: 1 } });
    coordinator.undo();
    expect(state()).toEqual({ shell: {}, page: {} });
    expect(coordinator.undo()).toBe(false);
    coordinator.redo();
    expect(state()).toEqual({ shell: {}, page: { a: 1 } });
    coordinator.redo();
    expect(state()).toEqual({ shell: { token: 1 }, page: { a: 1 } });
    coordinator.redo();
    expect(state()).toEqual({ shell: { token: 1 }, page: { a: 1, b: 1 } });
  });

  it("makes one step of changes to both docs that land together, and of a quick run in one", () => {
    const { coordinator, shell, page, write, later, state } = setup();
    write(page, "a", 1);
    later();
    // A token rename: the shell's token and the page's styles, in one edit.
    write(page, "style", 2);
    write(shell, "token", 2);
    write(page, "style", 3);
    coordinator.undo();
    expect(state()).toEqual({ shell: {}, page: { a: 1 } });
    coordinator.redo();
    expect(state()).toEqual({ shell: { token: 2 }, page: { a: 1, style: 3 } });
  });

  it("starts a new step after stopCapturing, even within the capture window", () => {
    const { coordinator, page, shell, write, state } = setup();
    write(page, "a", 1);
    coordinator.stopCapturing();
    write(shell, "token", 1);
    coordinator.undo();
    expect(state()).toEqual({ shell: {}, page: { a: 1 } });
  });

  it("drops every redo, in every doc, at a new change", () => {
    const { coordinator, shell, page, write, later, state } = setup();
    write(shell, "token", 1);
    later();
    write(page, "a", 1);
    coordinator.undo();
    coordinator.undo();
    later();
    write(page, "b", 1);
    expect(coordinator.canRedo).toBe(false);
    expect(shell.manager.redoStack).toHaveLength(0);
    expect(coordinator.redo()).toBe(false);
    expect(state()).toEqual({ shell: {}, page: { b: 1 } });
  });

  it("forgets a closed doc's part of each step, and steps left empty", () => {
    const { coordinator, shell, page, write, later, state } = setup();
    write(shell, "token", 1);
    later();
    write(page, "a", 1);
    write(shell, "token", 2);
    later();
    write(page, "b", 1);
    coordinator.remove(page.manager);
    coordinator.undo();
    expect(state()).toEqual({ shell: { token: 1 }, page: { a: 1, b: 1 } });
    coordinator.undo();
    expect(state()).toEqual({ shell: {}, page: { a: 1, b: 1 } });
    expect(coordinator.canUndo).toBe(false);
  });

  it("brings back the selection a step was made with", () => {
    let selection = ["x"];
    const restored: string[][] = [];
    const coordinator = new UndoCoordinator({
      captureTimeout: CAPTURE,
      selection: () => selection,
      restore: (ids) => restored.push(ids),
    });
    const ydoc = new Y.Doc();
    const manager = new Y.UndoManager([ydoc.getMap("m")], { trackedOrigins: new Set([ORIGIN]) });
    coordinator.add(manager);
    ydoc.transact(() => ydoc.getMap("m").set("k", 1), ORIGIN);
    selection = ["y"];
    coordinator.undo();
    expect(restored).toEqual([["x"]]);
  });
});
