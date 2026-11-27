import type * as Y from "yjs";

// Undo across a file stored per page (packages/doc shell.ts): the shell and each open page are separate Yjs docs,
// each with its own Y.UndoManager, and this keeps one undo order across them, so Ctrl Z undoes the last change
// whichever doc it was in. One edit can touch two docs at once (a token renamed on a page writes the shell and the
// page in one CanvasDoc transaction): what lands within the capture window is one step, undone and redone together.
//
// A step remembers the managers' own stack items, not how many there were: Yjs merges a quick run of changes into
// one item and skips items that no longer change anything, so counting would drift. Each manager keeps capturing on
// its own timer (Date.now, as this one's); a new step stops every other manager's capture, so no manager ever merges
// into an older step.

type StackItem = Y.UndoManager["undoStack"][number];
type StackEvent = { stackItem: StackItem; type: "undo" | "redo" };

type Step = { items: Map<Y.UndoManager, Set<StackItem>>; selection: string[] };

/** What the editor calls on undo, whether it is one manager (a whole-file doc) or this coordinator. */
export type Undo = { undo(): unknown; redo(): unknown; stopCapturing(): void };

export class UndoCoordinator implements Undo {
  private readonly managers = new Map<Y.UndoManager, () => void>();
  private undoSteps: Step[] = [];
  private redoSteps: Step[] = [];
  private capturing = false;
  private last = 0;
  /** While a step is being undone or redone: the items the managers push for the way back, by manager. */
  private collecting: Map<Y.UndoManager, Set<StackItem>> | null = null;

  constructor(
    private readonly options: {
      /** As the managers' own: changes closer together than this are one step. */
      captureTimeout: number;
      /** The selection to bring back with a step. */
      selection?: () => string[];
      restore?: (selection: string[]) => void;
    },
  ) {}

  /** Follows a manager's changes. Give it the same captureTimeout as this coordinator. */
  add(manager: Y.UndoManager): void {
    if (this.managers.has(manager)) return;
    const added = (event: StackEvent) => this.added(manager, event);
    const updated = () => {
      if (!this.collecting) this.last = Date.now();
    };
    manager.on("stack-item-added", added);
    manager.on("stack-item-updated", updated);
    this.managers.set(manager, () => {
      manager.off("stack-item-added", added);
      manager.off("stack-item-updated", updated);
    });
  }

  /** Stops following a manager (a page closed), and forgets its part of every step. Steps left empty go. */
  remove(manager: Y.UndoManager): void {
    this.managers.get(manager)?.();
    this.managers.delete(manager);
    const prune = (steps: Step[]) =>
      steps.filter((step) => {
        step.items.delete(manager);
        return step.items.size > 0;
      });
    this.undoSteps = prune(this.undoSteps);
    this.redoSteps = prune(this.redoSteps);
  }

  get canUndo(): boolean {
    return this.undoSteps.length > 0;
  }

  get canRedo(): boolean {
    return this.redoSteps.length > 0;
  }

  stopCapturing(): void {
    this.capturing = false;
    for (const manager of this.managers.keys()) manager.stopCapturing();
  }

  undo(): boolean {
    return this.apply(this.undoSteps, this.redoSteps, "undo");
  }

  redo(): boolean {
    return this.apply(this.redoSteps, this.undoSteps, "redo");
  }

  private added(manager: Y.UndoManager, event: StackEvent) {
    const collecting = this.collecting;
    if (collecting) {
      let items = collecting.get(manager);
      if (!items) {
        items = new Set();
        collecting.set(manager, items);
      }
      items.add(event.stackItem);
      return;
    }
    if (event.type !== "undo") return;
    const now = Date.now();
    const top = this.undoSteps[this.undoSteps.length - 1];
    if (top && this.capturing && now - this.last < this.options.captureTimeout) {
      const items = top.items.get(manager);
      if (items) items.add(event.stackItem);
      else top.items.set(manager, new Set([event.stackItem]));
    } else {
      for (const other of this.managers.keys()) if (other !== manager) other.stopCapturing();
      this.undoSteps.push({
        items: new Map([[manager, new Set([event.stackItem])]]),
        selection: this.options.selection?.() ?? [],
      });
    }
    this.last = now;
    this.capturing = true;
    // A new change ends every redo, in every doc (the manager that changed cleared its own).
    if (this.redoSteps.length) {
      this.redoSteps = [];
      for (const other of this.managers.keys()) if (other !== manager) other.clear(false, true);
    }
  }

  /**
   * Undoes (or redoes) the newest step that still changes something, manager by manager, newest first. Each
   * manager goes back only through the items of that step: older ones stay for older steps.
   */
  private apply(from: Step[], to: Step[], kind: "undo" | "redo"): boolean {
    this.stopCapturing();
    for (let step = from.pop(); step; step = from.pop()) {
      const back = new Map<Y.UndoManager, Set<StackItem>>();
      this.collecting = back;
      try {
        for (const [manager, items] of [...step.items].reverse()) {
          const stack = () => (kind === "undo" ? manager.undoStack : manager.redoStack);
          while (stack().length && items.has(stack()[stack().length - 1] as StackItem)) {
            if (kind === "undo") manager.undo();
            else manager.redo();
          }
        }
      } finally {
        this.collecting = null;
      }
      if (!back.size) continue;
      to.push({ items: back, selection: step.selection });
      this.options.restore?.(step.selection);
      this.stopCapturing();
      return true;
    }
    return false;
  }
}
