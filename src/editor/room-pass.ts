// Room passes started before their file's editor mounts: by the file route on a fresh load (the server mints one
// with the page), or by hovering the file. Its own module with no imports, because the route's loader lives in the
// app's entry bundle: anything it imports, every page downloads.

/** A pass into a file's room (convex/rooms.ts token). */
export type Pass = {
  token: string;
  expiresAt: number;
  role: "admin" | "editor" | "viewer";
};

const primedPasses = new Map<string, { at: number; pass: Promise<Pass | null> }>();
/** Bumped whenever the primed passes are forgotten, so a mint still on its way for the last person is dropped. */
let generation = 0;

/** A primed pass this old is asked for again rather than reused (passes last ten minutes, lib/roomToken.ts). */
const PRIME_REUSE_MS = 4 * 60_000;

/** A pass with less than this left is no use to a room that is about to connect. */
const MIN_LIFE_MS = 60_000;

/**
 * Starts getting a file's room pass before its editor opens, so the room can connect the moment it mounts instead
 * of first asking Convex. `mint` runs at most once every few minutes per file however often it is primed (hovering
 * a card primes it each time). A failed mint is forgotten, and the room asks for its own pass as usual.
 */
export function primeRoomPass(fileId: string, mint: () => Promise<Pass>) {
  const current = primedPasses.get(fileId);
  if (current && Date.now() - current.at < PRIME_REUSE_MS) return;
  primedPasses.set(fileId, { at: Date.now(), pass: mint().catch(() => null) });
}

/** A pass the server minted with the page (see the file route's loader). */
export function seedRoomPass(fileId: string, pass: Pass) {
  if (pass.expiresAt - Date.now() > MIN_LIFE_MS)
    primedPasses.set(fileId, { at: Date.now(), pass: Promise.resolve(pass) });
}

/** Takes the primed pass for a file, if one is still good for at least a minute. Each pass is taken once. */
export async function takePrimedPass(fileId: string): Promise<Pass | null> {
  const primed = primedPasses.get(fileId);
  if (!primed) return null;
  primedPasses.delete(fileId);
  const asked = generation;
  const pass = await primed.pass;
  if (asked !== generation) return null;
  return pass && pass.expiresAt - Date.now() > MIN_LIFE_MS ? pass : null;
}

/**
 * The primed pass for a file without taking it (warming the file ahead of opening it reads with it, and the room
 * still takes it when it opens). Null when none is primed, or it is too close to running out.
 */
export async function peekPrimedPass(fileId: string): Promise<Pass | null> {
  const primed = primedPasses.get(fileId);
  if (!primed) return null;
  const asked = generation;
  const pass = await primed.pass;
  if (asked !== generation) return null;
  return pass && pass.expiresAt - Date.now() > MIN_LIFE_MS ? pass : null;
}

// ---- Warming a file's docs ahead of opening it (editor/warm-file.ts does the work, in the editor's code) ----

const warmTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** How long a pointer rests on a file before its docs are fetched: one passing over on its way elsewhere doesn't. */
export const WARM_HOVER_MS = 120;

/** Starts warming a file after a short rest, unless cancelled first (the pointer left). */
export function scheduleWarm(fileId: string, start: () => void, delay = WARM_HOVER_MS) {
  if (warmTimers.has(fileId)) return;
  warmTimers.set(
    fileId,
    setTimeout(() => {
      warmTimers.delete(fileId);
      start();
    }, delay),
  );
}

/** The pointer left before the rest was up: nothing is fetched. A warm already under way finishes (it's cheap). */
export function cancelWarm(fileId: string) {
  const timer = warmTimers.get(fileId);
  if (timer === undefined) return;
  clearTimeout(timer);
  warmTimers.delete(fileId);
}

/** Bumped whenever the primed passes are forgotten (someone else signed in): warmed copies from before are dropped. */
export const passGeneration = () => generation;

/** Drops every primed pass: they were minted for whoever was signed in, so they go when that changes. */
export function forgetPrimedPasses() {
  generation++;
  primedPasses.clear();
}
