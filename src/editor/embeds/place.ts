import { MAX_RIVE_BYTES, normalizeEmbed, RIVE_TYPE, riveFileProblem } from "@straye/doc";
import { riveContents } from "~/lib/rive-scene";
import { insertSpecs, uploadImage } from "../clipboard";
import type { EditorStore } from "../store";
import { loadRiveRuntime } from "./rive-runtime";

// A .riv dropped on the canvas (or picked in the Embed section) is checked here first, for a quick answer, then
// uploaded with the file like an image (convex/uploadsNode.ts checks it again: its size and its first bytes) and read
// once in the browser for its first artboard's size and state machine.

/** Whether a dropped file is a .riv (browsers give it no type). */
export function isRiveFile(file: File): boolean {
  return /\.riv$/i.test(file.name) || file.type === RIVE_TYPE;
}

export type UploadedRive = {
  asset: string;
  name: string;
  width: number;
  height: number;
  artboard: string | undefined;
  stateMachine: string | undefined;
};

/** Checks a .riv, uploads it for the file and reads its first artboard. */
export async function uploadRive(store: EditorStore, file: File): Promise<UploadedRive> {
  if (file.size > MAX_RIVE_BYTES) {
    const size = Math.ceil(file.size / (1024 * 1024));
    throw new Error(
      `Rive files can be up to 20 MB, and ${file.name} is ${size} MB. Make its images smaller in Rive, then export it again.`,
    );
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const problem = riveFileProblem(bytes.subarray(0, 16));
  if (problem) throw new Error(problem);
  const [asset, contents] = await Promise.all([
    uploadImage(store, new File([bytes], file.name, { type: RIVE_TYPE })),
    loadRiveRuntime().then(async (runtime) => {
      const decoded = await runtime.load(bytes, undefined, false);
      try {
        return riveContents(runtime, decoded);
      } finally {
        decoded.unref();
      }
    }),
  ]);
  const first = contents.artboards[0];
  if (!first) throw new Error("That Rive file has no artboards.");
  return {
    asset,
    name: file.name.slice(0, 120),
    width: Math.max(1, Math.round(first.width)),
    height: Math.max(1, Math.round(first.height)),
    artboard: contents.artboards.length > 1 ? first.name : undefined,
    stateMachine: first.stateMachines[0]?.name,
  };
}

/** Uploads a .riv and places it as a frame the size of its artboard, where it was dropped or in the middle of view. */
export async function placeRive(store: EditorStore, file: File, at?: { clientX: number; clientY: number }) {
  // Uploading and reading the file takes a second or two: say it is under way, so the drop doesn't look lost.
  store.notify?.(`Adding ${file.name}`);
  const placed = await uploadRive(store, file);
  const embed = normalizeEmbed({
    kind: "rive",
    asset: placed.asset,
    name: placed.name,
    artboard: placed.artboard,
    stateMachine: placed.stateMachine,
    width: placed.width,
    height: placed.height,
  });
  const name = file.name.replace(/\.riv$/i, "").slice(0, 50) || "Rive";
  insertSpecs(store, [{ type: "frame", name, styles: { width: placed.width, height: placed.height }, embed }], at);
  store.notify?.(`Added ${file.name}`);
}
