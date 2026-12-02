import {
  ANIMATION_PRESETS,
  type CanvasDoc,
  keyframesInStylesheet,
  keyframesRule,
  sanitizeKeyframes,
} from "@straye/doc";

// Keyframes that travel with copied and pasted HTML (@straye/doc keyframes.ts). A paste whose HTML carries a <style>
// with @keyframes brings them into the file as shared keyframes, in the same step as the layers, so the animations
// those layers play (their inline animation styles, lifted into the animation field as they are inserted) find
// them. A copy carries the file's own keyframes its layers use, so pasting into another file brings them along.

export type KeyframesImport = {
  imported: string[];
  /** Pasted names the file already used for other keyframes, and the free names they came in under. */
  renamed: Record<string, string>;
  skipped: { name: string; errors: string[] }[];
};

/** Each preset's body as the sanitizer writes it, to tell a pasted copy of a preset from keyframes of its own. */
const PRESET_BODIES = new Map(ANIMATION_PRESETS.map((preset) => [preset.id, sanitizeKeyframes(preset.css).css]));

/**
 * Imports the @keyframes rules in a stylesheet. Rules the sanitizer would cut anything from are skipped with why,
 * and a rule that is exactly a preset under the preset's name is left alone (the preset already plays it).
 */
export function importPastedKeyframes(doc: CanvasDoc, css: string): KeyframesImport {
  const found = keyframesInStylesheet(css);
  const skipped: KeyframesImport["skipped"] = [];
  const rules: string[] = [];
  for (const entry of found) {
    if (entry.errors.length) skipped.push({ name: entry.name, errors: entry.errors });
    else if (PRESET_BODIES.get(entry.name) !== entry.css) rules.push(keyframesRule(entry.name, entry.css));
  }
  if (!rules.length) return { imported: [], renamed: {}, skipped };
  const result = doc.importKeyframes(rules.join("\n"));
  return { imported: result.imported, renamed: result.renamed, skipped: [...skipped, ...result.skipped] };
}

/** What a toast says about keyframes a paste left out, or null when it kept them all. */
export function skippedKeyframesMessage(result: KeyframesImport | null): string | null {
  if (!result?.skipped.length) return null;
  const names = result.skipped.map((entry) => `"${entry.name}"`).join(", ");
  const why = result.skipped[0]?.errors[0] ?? "";
  return `Keyframes ${names} weren't pasted: ${why}`;
}

/** The file's own keyframes that layers under `ids` play, as a <style> for a copy's HTML ("" when none). */
export function copiedKeyframesStyle(doc: CanvasDoc, ids: string[]): string {
  const used = new Set<string>();
  for (const id of ids)
    for (const nodeId of doc.subtreeIds(id))
      for (const entry of doc.node(nodeId)?.animation ?? []) used.add(entry.name);
  const rules = doc
    .keyframes()
    .filter((entry) => used.has(entry.name))
    .map((entry) => keyframesRule(entry.name, entry.css))
    .filter(Boolean);
  return rules.length ? `<style>\n${rules.join("\n")}\n</style>` : "";
}
