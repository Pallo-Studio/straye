import { useAction } from "convex/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { clearDocument, IndexeddbPersistence } from "y-indexeddb";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { type RoomPass, RoomProvider, type SyncStatus } from "~/lib/sync/provider";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { type PagedConnect, PagedRoom } from "./paged-room";

// A file's live doc in the browser: a shell doc plus one doc per page (packages/doc shell.ts), each in its own room
// on the Worker, which paged-room.ts opens. IndexedDB first (a reload paints at once, and edits made offline
// survive), then the rooms, which keep every open copy in sync. When a room refuses a change this browser made (it
// may only view the file), the local copy and its IndexedDB are thrown away and the room's loaded again, so the page
// never shows edits the file never got.

import { type Pass, takePrimedPass } from "./room-pass";

export type Room = {
  /** The file's shell doc (which carries presence). */
  ydoc: Y.Doc;
  /** The file's shell and pages; null until they are made. */
  paged: PagedRoom | null;
  /** Presence for this file: who is here, where they point, what they have selected. */
  awareness: Awareness | null;
  status: SyncStatus;
  /** The rooms' state has arrived, or the local copy has loaded and holds a page. */
  ready: boolean;
  synced: boolean;
  refused: string | null;
  /** A current room pass, for uploads. */
  pass: () => Promise<Pass>;
  /** Set when a room refused a change and the local copy was rolled back to the room's. */
  rolledBack: { reason: string; at: number } | null;
};

/** A room the editor can show: ready, with its shell and pages made. */
export type OpenRoom = Room & { paged: PagedRoom };

export const isOpen = (room: Room): room is OpenRoom => room.ready && room.paged !== null;

/** Real sockets and IndexedDB for a file's rooms (paged-room.ts makes fakes possible in tests). */
function browserConnect(fileId: string, pass: (fresh?: boolean) => Promise<Pass>, page: () => string): PagedConnect {
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  const base = `${protocol}://${window.location.host}/api/rooms/${fileId}`;
  return {
    socket: (ydoc, target, { awareness, refused, local }) =>
      new RoomProvider(ydoc, {
        url: (token) =>
          target.kind === "shell"
            ? `${base}/shell?token=${encodeURIComponent(token)}&page=${encodeURIComponent(page())}`
            : `${base}/pages/${encodeURIComponent(target.pageId)}?token=${encodeURIComponent(token)}`,
        pass,
        ...(awareness ? { awareness } : {}),
        ...(local ? { local } : {}),
        onRefusedWrite: refused,
      }),
    local: (name, ydoc) => new IndexeddbPersistence(name, ydoc),
    forget: (name) => clearDocument(name),
    state: (pageId, signal) => fetchPageState(fileId, pageId, pass, signal),
  };
}

/** How long one page state request may take before it is tried again (once). */
export const PAGE_STATE_TIMEOUT_MS = 10_000;

/**
 * A page's whole state over HTTP: each try is cut off after PAGE_STATE_TIMEOUT_MS, a failed or stalled one is tried
 * once more, and `signal` (the file closing) stops both. Throws when neither try answered, so the caller knows the
 * page loads by its socket instead; a room that answers with an error status gives null.
 */
export async function fetchPageState(
  fileId: string,
  pageId: string,
  pass: () => Promise<RoomPass>,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  let failure: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) break;
    try {
      const { token } = await pass();
      const timeout = AbortSignal.timeout(PAGE_STATE_TIMEOUT_MS);
      const response = await fetch(`/api/rooms/${fileId}/page-state/${encodeURIComponent(pageId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
    } catch (error) {
      failure = error;
    }
  }
  throw failure ?? new Error("The file closed.");
}

/**
 * `publicPass` replaces the member room pass for someone opening a shared link signed out. `role` is the person's
 * role as Convex reports it live: when it changes, the open socket gets a pass for the new role at once.
 */
export function useRoom(fileId: Id<"files">, publicPass?: () => Promise<Pass>, role?: Pass["role"]): Room {
  const memberPass = useAction(api.rooms.token);

  const pass = useMemo(() => {
    let cached: Pass | null = null;
    let pending: Promise<Pass> | null = null;
    return async (fresh = false): Promise<Pass> => {
      if (!fresh && cached && cached.expiresAt - Date.now() > 60_000) return cached;
      if (fresh) pending = null;
      const ask = async (): Promise<Pass> => {
        if (!fresh && !publicPass) {
          const primed = await takePrimedPass(fileId);
          if (primed) return primed;
        }
        return publicPass ? publicPass() : memberPass({ fileId });
      };
      pending ??= ask().then(
        (next) => {
          cached = next;
          pending = null;
          return next;
        },
        (error: unknown) => {
          pending = null;
          throw error;
        },
      );
      return pending;
    };
  }, [memberPass, publicPass, fileId]);

  // Ask for the pass the moment the file opens, alongside the local copy's load, rather than when the socket gets
  // round to it.
  useEffect(() => {
    void pass().catch(() => {});
  }, [pass]);

  const { room, renew } = useFileRoom(fileId, pass);

  // A role change (an admin demoted or promoted this person) reaches the room now, not when the pass runs out.
  const lastRole = useRef(role);
  useEffect(() => {
    if (lastRole.current === role) return;
    lastRole.current = role;
    void renew();
  }, [role, renew]);

  return room;
}

type RoomState = { room: Room; renew: () => Promise<void> };

/** A file's shell and its pages' rooms (paged-room.ts). */
function useFileRoom(fileId: Id<"files">, pass: (fresh?: boolean) => Promise<Pass>): RoomState {
  // A new set of docs for each file, and again after the shell refused a change.
  const [generation, setGeneration] = useState(0);
  const [rolledBack, setRolledBack] = useState<Room["rolledBack"]>(null);
  const [state, setState] = useState<{ paged: PagedRoom; awareness: Awareness } | null>(null);
  // The combined state of the shell's socket and the open page's, read whenever the paged room changes.
  const [shown, setShown] = useState<Pick<Room, "status" | "ready" | "synced" | "refused">>(INITIAL);

  useEffect(() => {
    void generation;
    const ydoc = new Y.Doc();
    const awareness = new Awareness(ydoc);
    awareness.setLocalState(null);
    let paged: PagedRoom | null = null;
    let alive = true;
    paged = new PagedRoom(
      fileId,
      browserConnect(fileId, pass, () => paged?.current ?? ""),
      {
        ydoc,
        awareness,
        onShellRefused: (reason) => {
          if (!alive || !paged) return;
          alive = false;
          setRolledBack({ reason, at: Date.now() });
          const done = paged;
          // Forget the shell's copy, here and in IndexedDB, then start over from the room's.
          void done
            .clearShell()
            .catch(() => {})
            .finally(() => {
              done.destroy();
              setGeneration((n) => n + 1);
            });
        },
        onPageRolledBack: (reason) => {
          if (alive) setRolledBack({ reason, at: Date.now() });
        },
      },
    );
    const read = (room: PagedRoom) =>
      setShown((current) =>
        current.status === room.status &&
        current.ready === room.ready &&
        current.synced === room.synced &&
        current.refused === room.refused
          ? current
          : {
              status: room.status,
              ready: room.ready,
              synced: room.synced,
              refused: room.refused,
            },
      );
    const opened = paged;
    const unsubscribe = opened.subscribe(() => read(opened));
    read(opened);
    setState({ paged, awareness });
    return () => {
      alive = false;
      unsubscribe();
      paged?.destroy();
      awareness.destroy();
      setState(null);
      setShown(INITIAL);
    };
  }, [fileId, pass, generation]);

  const paged = state?.paged ?? null;
  const { status, ready, synced, refused } = shown;
  const room = useMemo<Room>(
    () => ({
      ydoc: paged?.shell.ydoc ?? EMPTY_DOC,
      paged,
      awareness: state?.awareness ?? null,
      status,
      ready,
      synced,
      refused,
      pass,
      rolledBack,
    }),
    [paged, state, status, ready, synced, refused, pass, rolledBack],
  );
  const renew = useMemo(() => async () => paged?.renew(), [paged]);
  return useMemo(() => ({ room, renew }), [room, renew]);
}

const INITIAL = { status: "connecting", ready: false, synced: false, refused: null } as const;

/** The doc a room shows before its shell exists: never written. */
const EMPTY_DOC = new Y.Doc();
