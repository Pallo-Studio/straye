import { type AuditResult, auditPage } from "@straye/doc";
import type { EditorStore } from "../store";

type Snapshot = { result: AuditResult | null; updating: boolean };

/** Audits settled document and measured layout revisions, never selection or camera updates. */
export class LivePageAudit {
  private snapshot: Snapshot = { result: null, updating: true };
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private unsubscribe: (() => void) | undefined;
  private revision = "";

  constructor(
    private readonly store: EditorStore,
    private readonly frameId: string | null,
    private readonly audit = auditPage,
  ) {}

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  start() {
    this.unsubscribe = this.store.subscribe(this.refresh);
    // The audit measures the frame's layers: their artboard stays mounted while it runs, even scrolled out of view.
    const unpin = this.frameId ? this.store.pin([this.frameId]) : () => {};
    this.refresh();
    return () => {
      unpin();
      this.unsubscribe?.();
      clearTimeout(this.timer);
      this.revision = "";
    };
  }

  private publish(snapshot: Snapshot) {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }

  private refresh = () => {
    const { docTick, layoutTick } = this.store.view;
    const revision = `${docTick}:${layoutTick}`;
    if (revision === this.revision) return;
    this.revision = revision;
    clearTimeout(this.timer);
    if (!this.snapshot.updating) this.publish({ ...this.snapshot, updating: true });
    // Let a burst of edits and its DOM measurement settle before traversing the page.
    this.timer = setTimeout(() => {
      const frame = this.frameId ? this.store.doc.node(this.frameId) : null;
      const result =
        frame?.type === "frame" && frame.parentId === null
          ? this.audit(this.store.doc, frame.id, {
              measure: (id) => {
                const rect = this.store.rect(id);
                return rect ? { width: rect.width, height: rect.height } : null;
              },
            })
          : null;
      this.publish({ result, updating: false });
    }, 120);
  };
}
