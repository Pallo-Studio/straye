import { type CanvasDoc, setSemantics } from "@straye/doc";
import type { EditorStore } from "../store";

/** Offer actual visible text, without guessing which piece is the page's main heading. */
export function headingCandidates(doc: CanvasDoc, frameId: string) {
  const choices: { value: string; label: string }[] = [];
  const walk = (id: string) => {
    const node = doc.node(id);
    if (!node || node.hidden) return;
    if (node.type === "text" && node.text?.trim()) choices.push({ value: id, label: node.text.trim() });
    for (const child of doc.childIds(id)) walk(child);
  };
  walk(frameId);
  return choices;
}

export function chooseMainHeading(store: EditorStore, frameId: string, id: string): boolean {
  if (store.view.readOnly || !headingCandidates(store.doc, frameId).some((choice) => choice.value === id)) return false;
  store.checkpoint();
  store.edit((doc) => setSemantics(doc, [id], { tag: "h1" }));
  store.checkpoint();
  store.select([id]);
  return true;
}
