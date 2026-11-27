import { isManifest, isSnapshot, type PageSnapshot, type Snapshot, type VersionManifest } from "@straye/doc";
import type { ConvexReactClient } from "convex/react";
import { ConvexError } from "convex/values";
import { createContext, useContext, useSyncExternalStore } from "react";
import { api } from "../../convex/_generated/api";

// The editor's collaboration state, kept apart from the canvas store: which right panel is open (inspector,
// comments or version history), which version is being previewed, and the thread that is open. Also carries the
// file's id and room pass, so panels can reach the file's versions in Convex: read through its HTTP action
// (GET /docs/version on the deployment's site URL), named and restored through actions (convex/docOps.ts).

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
    /** Convex, for naming and restoring versions; views that only read versions leave it out. */
    readonly convex: Pick<ConvexReactClient, "action"> | null = null,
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

  /** A version's JSON from Convex (http.ts GET /docs/version), with this file's room pass. */
  private async readVersion(key: string, pageId?: string): Promise<{ ok: boolean; body: unknown }> {
    const { token } = await this.pass();
    const query = new URLSearchParams({ key, ...(pageId ? { page: pageId } : {}) });
    const response = await fetch(`${convexSiteUrl()}/docs/version?${query}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return { ok: response.ok, body: (await response.json().catch(() => null)) as unknown };
  }

  /**
   * Reads a saved version with this file's room pass: the whole file (format 1), or a paged file's manifest
   * (format 2), whose pages load one at a time (loadVersionPage).
   */
  async loadVersion(key: string): Promise<Snapshot | VersionManifest> {
    const { ok, body } = await this.readVersion(key);
    if (!ok || !(isSnapshot(body) || isManifest(body))) {
      throw new Error((body as { error?: string } | null)?.error ?? "That version couldn't be opened.");
    }
    return body;
  }

  /** One page of a paged file's version. */
  async loadVersionPage(key: string, pageId: string): Promise<PageSnapshot> {
    const { ok, body } = await this.readVersion(key, pageId);
    const page = body as PageSnapshot | { error?: string } | null;
    if (!ok || !page || !("nodes" in page) || !Array.isArray(page.nodes))
      throw new Error((page as { error?: string } | null)?.error ?? "That page of the version couldn't be opened.");
    return page;
  }

  private client(): Pick<ConvexReactClient, "action"> {
    if (!this.convex) throw new Error("Versions can't be changed from here.");
    return this.convex;
  }

  /**
   * Restores a version of a paged file on the server, page by page, after it saves the file as it is now as
   * "Before restore" (convex/docOps.ts restore, src/lib/server/version-restore.ts).
   */
  async restoreOnServer(key: string): Promise<{ pages: string[]; missing: string[] }> {
    const { token } = await this.pass();
    try {
      return await this.client().action(api.docOps.restore, { pass: token, key });
    } catch (error) {
      throw new Error(saidBy(error) ?? "Restoring didn't go through.");
    }
  }

  /** Saves the file as it is now under a name. */
  async nameVersion(name: string): Promise<void> {
    const { token } = await this.pass();
    try {
      await this.client().action(api.docOps.nameVersion, { pass: token, name });
    } catch (error) {
      throw new Error(saidBy(error) ?? "Saving the version didn't go through.");
    }
  }
}

/** The deployment's HTTP actions (VITE_CONVEX_SITE_URL). */
function convexSiteUrl(): string {
  const url = (import.meta.env.VITE_CONVEX_SITE_URL as string | undefined)?.trim().replace(/\/+$/, "");
  if (!url) throw new Error("VITE_CONVEX_SITE_URL is not set, so versions can't be read.");
  return url;
}

/** A refusal Convex meant people to read (a ConvexError's message). */
function saidBy(error: unknown): string | null {
  if (error instanceof ConvexError) return (error.data as { message?: string } | null)?.message ?? null;
  return null;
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
