import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";

// Presence on the wire: y-protocols awareness updates, which the file's room relays between the browsers (and
// agents) in a file. Shared by the room and the browser, with no Cloudflare or DOM imports, so tests can run it.
//
// A socket message is `varUint type` then, for awareness, `varUint8Array update`, as y-websocket frames it. An
// update is a list of `{ clientID, clock, state JSON }`; a null state means that client left.

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;
/**
 * A renewed room pass for an open socket (`varString token`), sent before the old one expires and whenever the
 * person's role changes. The room takes the pass's role from then on, and closes a socket whose pass ran out.
 */
export const MESSAGE_AUTH = 2;
/** Asks everyone to send their full presence again: a newcomer arrived, or the room woke from hibernation. */
export const MESSAGE_QUERY_AWARENESS = 3;

export type PresenceKind = "person" | "agent";

export type PresenceUser = {
  id: string;
  name: string;
  color: string;
  avatarUrl?: string;
  kind: PresenceKind;
  /** Someone from outside the team, for the badge on their cursor and avatar. Said by their own browser. */
  guest?: boolean;
};

/** One participant's presence. Positions are in world coordinates, so every screen can place them. */
export type PresenceState = {
  user: PresenceUser;
  cursor?: { x: number; y: number } | null;
  selection?: string[];
  page?: string;
  /** The part of the page this participant can see, in world coordinates. Followers copy it. */
  viewport?: { x: number; y: number; width: number; height: number };
  /** Agents only: the nodes an agent is reading or writing right now. */
  working?: { nodeIds: string[] };
};

/** What the MCP server passes FileShell.setAgentPresence: the room adds the agent kind and colour itself. */
export type AgentPresenceInput = Omit<PresenceState, "user"> & { user: { id: string; name: string } };

export type AwarenessEntry = { clientId: number; clock: number; state: unknown };

export function encodeAwarenessEntries(entries: AwarenessEntry[]): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, entries.length);
  for (const entry of entries) {
    encoding.writeVarUint(encoder, entry.clientId);
    encoding.writeVarUint(encoder, entry.clock);
    encoding.writeVarString(encoder, JSON.stringify(entry.state ?? null));
  }
  return encoding.toUint8Array(encoder);
}

export function decodeAwarenessEntries(update: Uint8Array): AwarenessEntry[] {
  const decoder = decoding.createDecoder(update);
  const count = decoding.readVarUint(decoder);
  const entries: AwarenessEntry[] = [];
  for (let i = 0; i < count; i++) {
    const clientId = decoding.readVarUint(decoder);
    const clock = decoding.readVarUint(decoder);
    let state: unknown = null;
    try {
      state = JSON.parse(decoding.readVarString(decoder));
    } catch {
      state = null;
    }
    entries.push({ clientId, clock, state });
  }
  return entries;
}

/** A whole socket message carrying an awareness update. */
export function awarenessMessage(entries: AwarenessEntry[]): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
  encoding.writeVarUint8Array(encoder, encodeAwarenessEntries(entries));
  return encoding.toUint8Array(encoder);
}

export function queryAwarenessMessage(): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_QUERY_AWARENESS);
  return encoding.toUint8Array(encoder);
}

export function authMessage(token: string): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_AUTH);
  encoding.writeVarString(encoder, token);
  return encoding.toUint8Array(encoder);
}

// ---- Keeping presence honest ----

/**
 * Colours people wear: cursors, selection outlines and avatar rings. Blue is reserved for your own, and violet for
 * agents, so no violet or purple is here: a glance at a colour says whether a person or an agent is at work.
 */
export const PRESENCE_COLORS = ["#e5484d", "#12a150", "#d97706", "#e93d82", "#0891b2", "#ea580c", "#65a30d"];
/** Straye violet: agents only. */
export const AGENT_COLOR = "#6d5bd0";

export function colorFor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return PRESENCE_COLORS[Math.abs(hash) % PRESENCE_COLORS.length] as string;
}

const MAX_STATE_BYTES = 16_000;
const MAX_IDS = 500;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function ids(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((id): id is string => typeof id === "string" && id.length <= 64).slice(0, MAX_IDS);
}

/**
 * What the room passes on for a participant: who they are comes from their room token, never from what their
 * browser claims, and everything else is checked for shape and size. Null for a state that is gone or unusable.
 */
export function sanitizePresence(
  raw: unknown,
  identity: { id: string; name: string; kind: PresenceKind },
): PresenceState | null {
  if (!raw || typeof raw !== "object") return null;
  if (JSON.stringify(raw).length > MAX_STATE_BYTES) return null;
  const input = raw as Record<string, unknown>;
  const user = (input.user ?? {}) as Record<string, unknown>;
  // The room picks the colour, like the name: a browser claiming violet would pass itself off as an agent.
  const color = identity.kind === "agent" ? AGENT_COLOR : colorFor(identity.id);
  const state: PresenceState = { user: { id: identity.id, name: identity.name, color, kind: identity.kind } };
  // Portraits come from this site only: an outside URL would let one participant track the others.
  if (typeof user.avatarUrl === "string" && /^\/(?!\/)[\w./-]{1,200}$/.test(user.avatarUrl)) {
    state.user.avatarUrl = user.avatarUrl;
  }
  // A guest badge is only ever a browser saying less of itself, so it is taken at its word.
  if (user.guest === true) state.user.guest = true;
  const cursor = input.cursor as Record<string, unknown> | null | undefined;
  if (cursor === null) state.cursor = null;
  else if (cursor && finite(cursor.x) && finite(cursor.y)) state.cursor = { x: cursor.x, y: cursor.y };
  const selection = ids(input.selection);
  if (selection) state.selection = selection;
  if (typeof input.page === "string" && input.page.length <= 64) state.page = input.page;
  const viewport = input.viewport as Record<string, unknown> | undefined;
  if (
    viewport &&
    finite(viewport.x) &&
    finite(viewport.y) &&
    finite(viewport.width) &&
    finite(viewport.height) &&
    viewport.width > 0 &&
    viewport.height > 0
  ) {
    state.viewport = { x: viewport.x, y: viewport.y, width: viewport.width, height: viewport.height };
  }
  // Only agents say what they are working on; a person's selection already shows that.
  const working = input.working as Record<string, unknown> | undefined;
  const workingIds = identity.kind === "agent" ? ids(working?.nodeIds) : undefined;
  if (workingIds) state.working = { nodeIds: workingIds };
  return state;
}
