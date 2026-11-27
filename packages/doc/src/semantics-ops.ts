import { isVirtualId, overrideFieldKey, splitVirtualId } from "./components";
import { type CanvasDoc, Refusal } from "./doc";
import { normalizeField, SEMANTIC_KEYS, type SemanticKey, type Semantics, TEXT_TAGS } from "./semantics";
import { normalizeSeo, normalizeSeoField, type PageSeo, SEO_KEYS } from "./seo";

// Writing a layer's semantics and a page's SEO. Semantics merge field by field: a patch sets the fields it names and
// null (or "") clears one. Inside an instance they are overrides, one per field, like its styles.

export type SemanticsPatch = { [K in SemanticKey]?: Semantics[K] | null | "" };

/** Checks a patch whole before anything is written, so a bad field refuses the call. */
export function normalizeSemanticsPatch(input: unknown): SemanticsPatch {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Semantics must be an object.");
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
    if (!(SEMANTIC_KEYS as readonly string[]).includes(key)) throw new Error(`Unknown semantics field: ${key}.`);
    out[key] = raw === null || raw === "" || raw === undefined ? null : normalizeField(key as SemanticKey, raw);
    if (out[key] === undefined) out[key] = null;
  }
  return out as SemanticsPatch;
}

/** Whether a tag suits a layer: SVGs take none, text can't be a list, an image or a sectioning box. */
export function tagRefusal(type: string, tag: string | undefined | null): string | null {
  if (!tag) return null;
  if (type === "svg") return "An SVG keeps its own <svg> element; it takes aria fields, not a tag.";
  if (type === "text" && !(TEXT_TAGS as string[]).includes(tag)) return `A text layer can't be <${tag}>.`;
  return null;
}

export function setSemantics(doc: CanvasDoc, ids: string[], input: SemanticsPatch): void {
  const patch = normalizeSemanticsPatch(input);
  doc.transact(() => {
    for (const id of ids.map((id) => baseLayer(doc, id))) {
      const node = doc.node(id);
      if (!node) throw new Error(`No node ${id}.`);
      const refusal = tagRefusal(node.type, patch.tag);
      if (refusal) throw new Refusal(`${node.name}: ${refusal}`);
      if (isVirtualId(id)) {
        const { instanceId, key } = splitVirtualId(id);
        const overrides = doc.overridesY(instanceId);
        for (const [field, value] of Object.entries(patch)) {
          const flat = overrideFieldKey(key, `h.${field}`);
          if (value === null || value === undefined) overrides.delete(flat);
          else if (overrides.get(flat) !== value) overrides.set(flat, value);
        }
        continue;
      }
      const map = doc.ynode(id);
      const next: Record<string, unknown> = { ...(map.get("semantics") as Semantics | undefined) };
      for (const [field, value] of Object.entries(patch)) {
        if (value === null || value === undefined) delete next[field];
        else next[field] = value;
      }
      // Fields another tag uses (an href once it is no longer a link) stay, unused, so switching back keeps them.
      if (Object.keys(next).length) map.set("semantics", next);
      else map.delete("semantics");
    }
  });
}

/**
 * The layer that holds a layer's HTML: a breakpoint shows its base design's layers, which are one element in code at
 * every width, so a breakpoint (or a layer in one) writes to its base's.
 */
function baseLayer(doc: CanvasDoc, id: string): string {
  if (isVirtualId(id)) {
    const { instanceId, key } = splitVirtualId(id);
    if (doc.rawNode(instanceId)?.breakpoint) return key;
    return id;
  }
  return doc.rawNode(id)?.breakpoint?.baseId ?? id;
}

/**
 * A page's SEO: merged with what it has (null or "" clears a field), or replaced whole with `replace`. A breakpoint's
 * is its base design's: the page is one page at every width.
 */
export function setPageSeo(
  doc: CanvasDoc,
  frameId: string,
  input: Partial<Record<keyof PageSeo, unknown>> | null,
  options: { replace?: boolean } = {},
): PageSeo | null {
  if (!doc.isArtboard(frameId))
    throw new Refusal("Page SEO belongs to a top-level frame (a page). Pick the frame the layer is in.");
  const id = doc.rawNode(frameId)?.breakpoint?.baseId ?? frameId;
  const map = doc.ynode(id);
  if (input === null) {
    doc.transact(() => map.delete("seo"));
    return null;
  }
  const current = options.replace ? {} : ((map.get("seo") as PageSeo | undefined) ?? {});
  const next: Record<string, unknown> = { ...structuredClone(current) };
  for (const [key, raw] of Object.entries(input)) {
    if (!(SEO_KEYS as readonly string[]).includes(key)) throw new Error(`Unknown page SEO field: ${key}.`);
    if (raw === null || raw === "" || raw === undefined) {
      delete next[key];
      continue;
    }
    const value = normalizeSeoField(key as keyof PageSeo, raw);
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  const seo = normalizeSeo(next);
  doc.transact(() => {
    if (Object.keys(seo).length) map.set("seo", seo);
    else map.delete("seo");
  });
  return seo;
}
