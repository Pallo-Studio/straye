import type { AnimationOutput } from "@straye/doc";
import { useSyncExternalStore } from "react";
import { Seg } from "./panels/controls";
import type { EditorStore } from "./store";

// The code export setting for layers' animations (@straye/doc animation-code.ts): CSS keyframes, the default, or
// Motion elements for React. Picked in the Export section, or in Inspect's code when it shows React or Tailwind,
// and remembered in this browser like the page head choice (seo/copy.ts).

const KEY = "straye-animation-output";
const listeners = new Set<() => void>();
let memory: AnimationOutput | null = null;

export function animationOutput(): AnimationOutput {
  if (memory) return memory;
  try {
    return localStorage.getItem(KEY) === "motion" ? "motion" : "css";
  } catch {
    return "css";
  }
}

export function setAnimationOutput(value: AnimationOutput) {
  memory = value;
  try {
    localStorage.setItem(KEY, value);
  } catch {
    // Private windows can refuse storage; the choice then lasts until the page reloads.
  }
  for (const listener of listeners) listener();
}

export function useAnimationOutput(): AnimationOutput {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    animationOutput,
    () => "css" as const,
  );
}

/** Whether any layer in the selection, or under it, plays an animation: only then is the choice shown. */
export function selectionAnimates(store: EditorStore, ids: string[]): boolean {
  for (const root of store.doc.roots(ids))
    for (const id of store.doc.subtreeIds(root)) if (store.doc.node(id)?.animation?.length) return true;
  return false;
}

const OPTIONS: { value: AnimationOutput; label: string }[] = [
  { value: "css", label: "CSS" },
  { value: "motion", label: "Motion" },
];

/** The choice as a row, for the Export section and Inspect's code. */
export function AnimationOutputRow({ store, ids, note }: { store: EditorStore; ids: string[]; note?: string }) {
  const value = useAnimationOutput();
  if (!selectionAnimates(store, ids)) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between text-xs leading-4">
        <span className="text-text-fade">Animations in code</span>
        <span className="text-[11px] leading-[14px] text-text-fade">{note ?? "Motion is React only"}</span>
      </div>
      <Seg label="Animations in code" options={OPTIONS} value={value} onChange={setAnimationOutput} />
    </div>
  );
}
