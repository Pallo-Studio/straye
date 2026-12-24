import { useAction, useConvex } from "convex/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { clearDocument, IndexeddbPersistence } from "y-indexeddb";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { ConvexDocConnection, fetchDocState, type SyncClient, type SyncStatus } from "~/lib/sync/convex-connect";
import { ConvexPresence } from "~/lib/sync/convex-presence";
import { forgetKept, isKept, keptCopy } from "~/lib/sync/kept";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { SAVE_ALONE_MS, SAVE_TOGETHER_MS } from "../../convex/lib/syncWire";
import { type PagedConnect, PagedRoom } from "./paged-room";
import { takeWarmFile } from "./warm-file";

// A file's live doc in the browser: a shell doc plus one doc per page (packages/doc shell.ts), each synced through
// Convex (src/lib/sync/convex-connect.ts), which paged-room.ts opens. IndexedDB first (a reload paints at once, and edits made offline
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

/** Convex-backed docs and IndexedDB for a file (paged-room.ts makes fakes possible in tests). */
function convexConnect(client: SyncClient, pass: (fresh?: boolean) => Promise<Pass>): PagedConnect {
  // The shell's connection carries the file's presence; every doc saves faster while someone else is here.
  let presence: ConvexPresence | null = null;
  const saveEvery = () => ((presence?.others() ?? 0) > 0 ? SAVE_TOGETHER_MS : SAVE_ALONE_MS);
  return {
    socket: (ydoc, target, { awareness, refused, local, store }) => {
      const connection = new ConvexDocConnection(client, ydoc, {
        doc: target.kind === "shell" ? "shell" : target.pageId,
        pass,
        refused,
        saveEvery,
        ...(local ? { local, kept: keptCopy(store) } : {}),
      });
      if (!awareness) return connection;
      const shellPresence = new ConvexPresence(client, awareness, pass);
      presence = shellPresence;
      return {
        get status() {
          return connection.status;
        },
        get synced() {
          return connection.synced;
        },
        get refused() {
          return connection.refused;
        },
        get unsent() {
          return connection.unsent;
        },
        subscribe: (listener) => connection.subscribe(listener),
        renew: async () => {
          await connection.renew();
          await shellPresence.renew();
        },
        destroy: () => {
          shellPresence.destroy();
          if (presence === shellPresence) presence = null;
          connection.destroy();
        },
      };
    },
    local: (name, ydoc) => {
      const copy = new IndexeddbPersistence(name, ydoc);
      return {
        whenSynced: copy.whenSynced,
        destroy: () => copy.destroy(),
        clearData: () => forgetKept(name).then(() => copy.clearData()),
      };
    },
    forget: (name) => forgetKept(name).then(() => clearDocument(name)),
    stored: isKept,
    state: (pageId) => fetchDocState(client, pass, pageId),
  };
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

  const client = useConvex() as unknown as SyncClient;
  const { room, renew } = useFileRoom(fileId, pass, client);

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
function useFileRoom(fileId: Id<"files">, pass: (fresh?: boolean) => Promise<Pass>, client: SyncClient): RoomState {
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
    paged = new PagedRoom(fileId, convexConnect(client, pass), {
      ydoc,
      awareness,
      // Hovering the file fetched its shell and first page (warm-file.ts): the first open shows them at once.
      warm: generation === 0 ? takeWarmFile(fileId) : null,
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
    });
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
  }, [fileId, pass, client, generation]);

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
