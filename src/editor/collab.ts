import { isManifest, isSnapshot, type PageSnapshot, type Snapshot, type VersionManifest } from "@straye/doc";
import { createContext, useContext, useSyncExternalStore } from "react";

// The editor's collaboration state, kept apart from the canvas store: which right panel is open (inspector,
// comments or version history), which version is being previewed, and the thread that is open. Also carries the
// file's id and room pass, so panels can reach the file's routes on the Worker.

export type SidePanel = "inspector" | "comments" | "history";

/** A version being previewed: the whole file, or a paged file's manifest whose pages load as they are viewed. */
export type VersionPreview = {
  versionId: string;
  key: string;
  title: string;
  when: string;
  snapshot: Snapshot | VersionManifest;
};

/** Where a new comment is being placed: on a node, at an offset from its top left, or loose on the page. */
export type CommentDraft = {
  pageId: string;
  nodeId: string | null;
  offset: { x: number; y: number };
  x: number;
  y: number;
};

export type CollabView = {
  panel: SidePanel;
  preview: VersionPreview | null;
  /** The comment thread open on the canvas. */
  thread: string | null;
  /** A comment being written, before it becomes a thread. */
  draft: CommentDraft | null;
  /** The comments panel shows resolved threads (and their pins show, faded). */
  showResolved: boolean;
  sharing: boolean;
  naming: boolean;
};

type Listener = () => void;

export class Collab {
  view: CollabView = {
    panel: "inspector",
    preview: null,
    thread: null,
    draft: null,
    showResolved: false,
    sharing: false,
    naming: false,
  };
  private listeners = new Set<Listener>();

  constructor(
    readonly fileId: string,
    /** A current room pass for this file. */
    readonly pass: () => Promise<{ token: string; role: "admin" | "editor" | "viewer" }>,
    /** Signed-in members get comments, sharing and version history; anonymous link visitors don't. */
    readonly member: boolean = true,
    /** A guest: comments and history, but no sharing, libraries or agents. */
    readonly guest: boolean = false,
  ) {}

  /** Sharing and libraries: members of the team only. */
  get teamMember(): boolean {
    return this.member && !this.guest;
  }

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(patch: Partial<CollabView>) {
    this.view = { ...this.view, ...patch };
    for (const listener of this.listeners) listener();
  }

  togglePanel(panel: SidePanel) {
    this.set({ panel: this.view.panel === panel ? "inspector" : panel });
  }

  /**
   * Reads a saved version through the Worker with this file's room pass: the whole file (format 1), or a paged
   * file's manifest (format 2), whose pages load one at a time (loadVersionPage).
   */
  async loadVersion(key: string): Promise<Snapshot | VersionManifest> {
    const { token } = await this.pass();
    const response = await fetch(`/api/rooms/${this.fileId}/versions/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await response.json().catch(() => null)) as unknown;
    if (!response.ok || !(isSnapshot(body) || isManifest(body))) {
      throw new Error((body as { error?: string } | null)?.error ?? "That version couldn't be opened.");
    }
    return body;
  }

  /** One page of a paged file's version. */
  async loadVersionPage(key: string, pageId: string): Promise<PageSnapshot> {
    const { token } = await this.pass();
    const response = await fetch(
      `/api/rooms/${this.fileId}/versions/${encodeURIComponent(key)}?page=${encodeURIComponent(pageId)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const body = (await response.json().catch(() => null)) as PageSnapshot | { error?: string } | null;
    if (!response.ok || !body || !("nodes" in body) || !Array.isArray(body.nodes))
      throw new Error((body as { error?: string } | null)?.error ?? "That page of the version couldn't be opened.");
    return body;
  }

  /**
   * Restores a version of a paged file on the server, page by page, after it saves the file as it is now as
   * "Before restore" (src/lib/server/version-restore.ts).
   */
  async restoreOnServer(key: string): Promise<{ pages: string[]; missing: string[] }> {
    const { token } = await this.pass();
    const response = await fetch(`/api/rooms/${this.fileId}/versions/restore`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ key }),
    });
    const body = (await response.json().catch(() => null)) as {
      pages?: string[];
      missing?: string[];
      error?: string;
    } | null;
    if (!response.ok) throw new Error(body?.error ?? "Restoring didn't go through.");
    return { pages: body?.pages ?? [], missing: body?.missing ?? [] };
  }

  /** Saves the file as it is now under a name. */
  async nameVersion(name: string): Promise<void> {
    const { token } = await this.pass();
    const response = await fetch(`/api/rooms/${this.fileId}/versions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    if (!response.ok) throw new Error(body?.error ?? "Saving the version didn't go through.");
  }
}

export const CollabContext = createContext<Collab | null>(null);

export function useCollab(): Collab {
  const collab = useContext(CollabContext);
  if (!collab) throw new Error("useCollab() needs a <CollabContext> above it.");
  return collab;
}

export function useCollabView<T>(pick: (view: CollabView) => T): T {
  const collab = useCollab();
  return useSyncExternalStore(
    collab.subscribe,
    () => pick(collab.view),
    () => pick(collab.view),
  );
}
