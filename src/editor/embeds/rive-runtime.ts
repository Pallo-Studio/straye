import type * as rc from "@rive-app/canvas/rive_advanced.mjs";
import { RIVE_RUNTIME_PATH } from "@straye/doc";
import { useEffect, useState } from "react";
import { type RiveContents, riveContents } from "~/lib/rive-scene";

// The Rive runtime in the editor: @rive-app/canvas, imported the first time a Rive embed draws (never with the
// editor's own code, and never preloaded: scripts/route-preload.ts follows static imports only), with its wasm
// served from this app's own origin at a pinned path (vite.config.ts serves and copies it), never a CDN. Each .riv
// is fetched and decoded once and shared by every layer drawing it (riveFile), until the last one lets go.

let runtime: Promise<rc.RiveCanvas> | null = null;

/** The runtime, loaded on first use. */
export function loadRiveRuntime(): Promise<rc.RiveCanvas> {
  runtime ??= import("@rive-app/canvas")
    .then(({ RuntimeLoader }) => {
      RuntimeLoader.setWasmUrl(`${RIVE_RUNTIME_PATH}/rive.wasm`);
      RuntimeLoader.setWasmFallbackUrl(`${RIVE_RUNTIME_PATH}/rive_fallback.wasm`);
      RuntimeLoader.setWasmThreadsUrl(null);
      return RuntimeLoader.awaitInstance() as unknown as Promise<rc.RiveCanvas>;
    })
    .catch((error: unknown) => {
      runtime = null;
      throw error;
    });
  return runtime;
}

type Entry = { file: Promise<rc.File>; users: number };
const files = new Map<string, Entry>();
/** What each file holds, kept after the file is let go (it's small, and panels ask again). */
const contentsCache = new Map<string, RiveContents>();

/** Fetches and decodes a .riv once, however many layers draw it. Each call is one user; `release` lets go. */
export function riveFile(asset: string): { file: Promise<rc.File>; release: () => void } {
  let entry = files.get(asset);
  if (!entry) {
    const file = (async () => {
      const [rive, response] = await Promise.all([loadRiveRuntime(), fetch(asset)]);
      if (!response.ok) throw new Error(`The Rive file didn't load (${response.status}).`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      // Assets the file links to stay out: no requests to Rive's CDN.
      return rive.load(bytes, undefined, false);
    })();
    entry = { file, users: 0 };
    files.set(asset, entry);
    file.catch(() => {
      if (files.get(asset) === entry) files.delete(asset);
    });
  }
  const held = entry;
  held.users++;
  let released = false;
  return {
    file: held.file,
    release: () => {
      if (released) return;
      released = true;
      held.users--;
      // Kept a moment, so a layer that remounts (an undo, a page switch) doesn't decode it again.
      setTimeout(() => {
        if (held.users > 0 || files.get(asset) !== held) return;
        files.delete(asset);
        void held.file.then((file) => file.unref()).catch(() => {});
      }, 5000);
    },
  };
}

/** What a file holds (artboards, state machines, inputs), read once per file. */
export async function riveFileContents(asset: string): Promise<RiveContents> {
  const known = contentsCache.get(asset);
  if (known) return known;
  const handle = riveFile(asset);
  try {
    const file = await handle.file;
    const contents = riveContents(await loadRiveRuntime(), file);
    contentsCache.set(asset, contents);
    return contents;
  } finally {
    handle.release();
  }
}

/** A file's contents if they were read already (by a panel), for choices that can't wait. */
export function cachedRiveContents(asset: string): RiveContents | null {
  return contentsCache.get(asset) ?? null;
}

/** A file's contents for panels, null while it loads or when it can't be read (with the reason in `error`). */
export function useRiveContents(asset: string | undefined): { contents: RiveContents | null; error: string | null } {
  const [state, setState] = useState<{ asset: string; contents: RiveContents | null; error: string | null } | null>(
    null,
  );
  useEffect(() => {
    if (!asset) return;
    let live = true;
    riveFileContents(asset).then(
      (contents) => live && setState({ asset, contents, error: null }),
      (error: unknown) =>
        live && setState({ asset, contents: null, error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      live = false;
    };
  }, [asset]);
  return state && state.asset === asset ? state : { contents: null, error: null };
}
