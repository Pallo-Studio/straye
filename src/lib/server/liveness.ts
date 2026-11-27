// Telling a socket someone is on from one whose browser went away without closing it (sync-room.ts).

/**
 * A socket the browser hasn't spoken on for this long is gone, even though its connection never closed: a laptop that
 * went to sleep, a frozen tab, a network that dropped without a close frame. Browsers ping every 15 s (provider.ts),
 * once a minute in a throttled background tab, and the runtime answers each without waking the room (sync-room.ts
 * lastHeard counts it). Until it is closed such a socket would count as someone in the file,
 * and the room would never save a version on the last person leaving or clear unused video uploads.
 */
export const SILENT_MS = 3 * 60_000;

/** A socket's last word is written down at most this often, so a busy socket doesn't rewrite its attachment. */
export const SEEN_WRITE_MS = 20_000;

/** Whether nobody has spoken on a socket since `seenAt`. One from before sockets were stamped (none) isn't judged. */
export function isSilent(seenAt: number | undefined, now: number): boolean {
  return seenAt !== undefined && now - seenAt >= SILENT_MS;
}

/** Whether a message at `now` should stamp the socket again. */
export function shouldStamp(seenAt: number | undefined, now: number): boolean {
  return !(now - (seenAt ?? 0) < SEEN_WRITE_MS);
}
