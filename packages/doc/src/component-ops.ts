import type * as Y from "yjs";
import {
  findMain,
  isVirtualId,
  matchLayers,
  nodesScope,
  overrideFieldKey,
  PATH_SEP,
  PLACEMENT_PROPS,
  parseRef,
  parseVariantName,
  pickVariant,
  qualifyRef,
  SCENE_FIELD,
  type Scope,
  splitVirtualId,
  styleField,
  TRANSFORM_FIELD,
  translateOverrides,
  underKey,
  type VariantProperty,
  variantName,
  variantProperties,
} from "./components";
import { px } from "./css";
import { byIndex, CanvasDoc, INSTANCE_LAYERS, newId, Refusal } from "./doc";
import { docFromNodes, docFromSnapshot, toSnapshot } from "./snapshot";
import type {
  ComponentDef,
  ComponentInfo,
  ComponentProperty,
  ComponentPropertyType,
  LibraryCopy,
  NodeData,
  Placement,
  StyleInput,
} from "./types";

// The component operations: making components and instances, overrides, variants, properties and libraries. They
// mirror Figma's commands and back the editor and the MCP tools alike. Reads and the per-layer writes (styles, text,
// visibility inside instances) are on CanvasDoc itself (doc.ts), so every existing tool handles instances.

/** The look Figma gives a component set's frame: a dashed outline around the variants, laid out in a row. */
export const COMPONENT_SET_STYLES: StyleInput = {
  display: "flex",
  flexDirection: "row",
  alignItems: "flex-start",
  gap: 24,
  padding: 24,
  borderRadius: 8,
  borderWidth: 1,
  borderStyle: "dashed",
  borderColor: "#8B5CF6",
};

function mainAncestor(doc: CanvasDoc, id: string): string | null {
  for (const ancestor of doc.ancestorIds(id)) if (doc.rawNode(ancestor)?.component) return ancestor;
  return null;
}

/**
 * Wraps nodes in a frame that hugs them, at the first one's place (for agents, which have no layout to measure).
 * Placed nodes keep their spots inside it; nodes in a flex flow stay in a flex flow.
 */
export function wrapToHug(doc: CanvasDoc, ids: string[], name: string): string {
  const roots = doc.roots(ids);
  const nodes = roots.map((id) => doc.requireNode(id));
  const first = nodes[0];
  if (!first) throw new Refusal("Nothing to wrap.");
  const parent = first.parentId ? doc.requireNode(first.parentId) : null;
  const placed = parent?.styles.display !== "flex" || first.styles.position === "absolute";
  return doc.transact(() => {
    if (!placed) {
      const direction = parent?.styles.flexDirection?.startsWith("column") ? "column" : "row";
      return doc.wrapInFrame(roots, { name, styles: { display: "flex", flexDirection: direction } });
    }
    const boxes = nodes.map((node) => {
      const left = px(node.styles.left) ?? 0;
      const top = px(node.styles.top) ?? 0;
      return { left, top, right: left + (px(node.styles.width) ?? 0), bottom: top + (px(node.styles.height) ?? 0) };
    });
    const left = Math.min(...boxes.map((box) => box.left));
    const top = Math.min(...boxes.map((box) => box.top));
    const styles: StyleInput = { left, top };
    if (parent) styles.position = "absolute";
    if (roots.length === 1) {
      // One node: a flex frame hugging it, so its size follows the node's.
      Object.assign(styles, { display: "flex", flexDirection: "column" });
      const frame = doc.wrapInFrame(roots, { name, styles });
      doc.updateStyles(roots, { position: null, left: null, top: null });
      return frame;
    }
    styles.width = Math.max(...boxes.map((box) => box.right)) - left;
    styles.height = Math.max(...boxes.map((box) => box.bottom)) - top;
    const frame = doc.wrapInFrame(roots, { name, styles });
    roots.forEach((id, i) => {
      const box = boxes[i] as (typeof boxes)[number];
      doc.updateStyles(id, { position: "absolute", left: box.left - left, top: box.top - top });
    });
    return frame;
  });
}

/**
 * Ctrl Alt K: makes a main component. A frame becomes one in place; anything else (several layers, a text, an
 * instance) is wrapped first, with `wrap` (the editor passes its own, which measures the layout).
 */
export function createComponent(
  doc: CanvasDoc,
  ids: string[],
  options: { name?: string; description?: string; wrap?: (ids: string[]) => string } = {},
): string {
  const roots = doc.roots(ids);
  if (!roots.length) throw new Refusal("Select the layers to make a component from.");
  if (roots.some(isVirtualId)) throw new Refusal(INSTANCE_LAYERS);
  for (const id of roots) {
    if (mainAncestor(doc, id)) throw new Refusal("A component can't go inside another component.");
    if (doc.rawSubtreeIds(id).some((nodeId) => doc.rawNode(nodeId)?.component || doc.rawNode(nodeId)?.componentSet))
      throw new Refusal("Those layers already hold a component.");
  }
  return doc.transact(() => {
    const only = roots.length === 1 ? doc.requireNode(roots[0] as string) : null;
    const usable = only && only.type === "frame" && !only.instance;
    const name = options.name ?? (only ? only.name : "Component");
    const id = usable && only ? only.id : (options.wrap ?? ((list) => wrapToHug(doc, list, name)))(roots);
    const def: ComponentDef = {};
    if (options.description) def.description = options.description;
    doc.ynode(id).set("component", def);
    if (options.name) doc.rename(id, options.name);
    return id;
  });
}

/** Where a new instance goes and what places it there: left and top on the canvas or in a placed frame. */
function placementStyles(doc: CanvasDoc, placement: Placement, at?: { left?: number; top?: number }): StyleInput {
  if (!placement.parentId) {
    const pageId = placement.pageId ?? doc.pages()[0]?.id ?? "";
    const spot = doc.findEmptySpot(pageId);
    return { left: at?.left ?? spot.left, top: at?.top ?? spot.top };
  }
  const parent = doc.requireNode(placement.parentId);
  const flows = /flex|grid/.test(String(parent.styles.display ?? ""));
  if (flows && at?.left === undefined && at?.top === undefined) return {};
  return { position: "absolute", left: at?.left ?? 0, top: at?.top ?? 0 };
}

/** A new instance of `ref` (a main's id, or "<libraryFileId>:<id>"). */
export function createInstance(
  doc: CanvasDoc,
  ref: string,
  placement: Placement,
  options: { left?: number; top?: number; name?: string; styles?: StyleInput } = {},
): string {
  const main = findMain(doc.componentSource, ref);
  if (!main) throw new Refusal(`No component ${ref}.`);
  if (!doc.canPlaceInstance(ref, placement.parentId)) throw new Refusal("An instance can't go inside its own main.");
  const styles = { ...placementStyles(doc, placement, options), ...options.styles };
  return doc.createNode(
    { type: "frame", name: options.name ?? instanceName(main), styles, instance: { componentId: ref, overrides: {} } },
    placement,
  );
}

/** An instance is named after its component, or its component set for a variant ("Button", not "Size=Large"). */
function instanceName(main: { scope: Scope; node: NodeData }): string {
  const parent = main.node.parentId ? main.scope.node(main.node.parentId) : null;
  return parent?.componentSet ? parent.name : main.node.name;
}

/** Alt drag from Assets: the component's layers as plain layers, as if inserted and detached. */
export function insertDetached(
  doc: CanvasDoc,
  ref: string,
  placement: Placement,
  options: { left?: number; top?: number } = {},
): string {
  return doc.transact(() => {
    const id = createInstance(doc, ref, placement, options);
    doc.detach(id);
    return id;
  });
}

/** The instance that stores a layer's overrides, and the layer's key there ("" for the instance itself). */
function overrideTarget(doc: CanvasDoc, id: string): { instanceId: string; key: string } {
  if (isVirtualId(id)) return splitVirtualId(id);
  if (!doc.isInstance(id)) throw new Refusal(`${doc.requireNode(id).name} is not an instance.`);
  return { instanceId: id, key: "" };
}

/**
 * Resets overrides: all of an instance's (its position stays), or one layer's and everything under it. `field`
 * narrows it to one property: "text", "hidden", "name", "svg", "swap" or "styles.<prop>".
 */
export function resetOverrides(doc: CanvasDoc, id: string, field?: string): void {
  const { instanceId, key } = overrideTarget(doc, id);
  doc.transact(() => {
    const overrides = doc.overridesY(instanceId);
    if (key) {
      if (!field || field === "slot") clearSlots(doc, instanceId, key);
      if (field === "slot") return;
      const flat = field
        ? overrideFieldKey(
            key,
            field
              .replace(/^styles\./, styleField(""))
              .replace(/^semantics\./, "h.")
              .replace(/^transform\./, TRANSFORM_FIELD)
              .replace(/^scene3d\./, SCENE_FIELD),
          )
        : null;
      // The words go with their formatting (rich-text.ts): resetting text resets both.
      const runs = field === "text" ? overrideFieldKey(key, "runs") : null;
      for (const name of Array.from(overrides.keys()))
        if (flat ? name === flat || name === runs : underKey(name, key)) overrides.delete(name);
      return;
    }
    const styles = doc.ynode(instanceId).get("styles") as Y.Map<string>;
    if (field) {
      if (field.startsWith("styles.")) styles.delete(field.slice(7));
      else if (field === "name")
        doc.rename(instanceId, findMain(doc.componentSource, instanceRef(doc, instanceId))?.node.name ?? "");
      else if (field === "shader") doc.ynode(instanceId).delete("shader");
      else if (field === "video") doc.ynode(instanceId).delete("video");
      else if (field === "embed") doc.ynode(instanceId).delete("embed");
      else if (field === "animation") doc.ynode(instanceId).delete("animation");
      else if (field.startsWith("semantics.")) {
        const own = { ...(doc.ynode(instanceId).get("semantics") as Record<string, unknown> | undefined) };
        delete own[field.slice(10)];
        if (Object.keys(own).length) doc.ynode(instanceId).set("semantics", own);
        else doc.ynode(instanceId).delete("semantics");
      } else if (field.startsWith("transform.") || field.startsWith("scene3d.")) {
        const [name, prop] = field.split(".") as [string, string];
        const own = { ...(doc.ynode(instanceId).get(name) as Record<string, unknown> | undefined) };
        delete own[prop];
        if (Object.keys(own).length) doc.ynode(instanceId).set(name, own);
        else doc.ynode(instanceId).delete(name);
      }
      return;
    }
    doc.ynode(instanceId).delete("shader");
    doc.ynode(instanceId).delete("video");
    doc.ynode(instanceId).delete("embed");
    doc.ynode(instanceId).delete("semantics");
    doc.ynode(instanceId).delete("transform");
    doc.ynode(instanceId).delete("scene3d");
    doc.ynode(instanceId).delete("animation");
    for (const name of Array.from(overrides.keys())) overrides.delete(name);
    for (const prop of Array.from(styles.keys())) if (!PLACEMENT_PROPS.has(prop)) styles.delete(prop);
    clearSlots(doc, instanceId, "");
  });
}

/** Deletes what an instance put in the slot at `key` and in slots under it ("" for every slot). */
function clearSlots(doc: CanvasDoc, instanceId: string, key: string) {
  const ids = doc.rawChildIds(instanceId).filter((id) => {
    const slotOf = doc.rawNode(id)?.slotOf;
    return slotOf !== undefined && (!key || slotOf === key || slotOf.startsWith(`${key}${PATH_SEP}`));
  });
  if (ids.length) doc.deleteNodes(ids);
}

/** The keys of the slots an instance has filled, with how many layers each holds. */
export function filledSlots(doc: CanvasDoc, instanceId: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const id of doc.rawChildIds(instanceId)) {
    const slotOf = doc.rawNode(id)?.slotOf;
    if (slotOf !== undefined) out.set(slotOf, (out.get(slotOf) ?? 0) + 1);
  }
  return out;
}

/**
 * Makes frames in a main component slots (or plain frames again, with null): instances can then put their own
 * layers there in place of the frame's children, which stay as the default. `name` is the slot's prop in code.
 */
export function setSlot(doc: CanvasDoc, ids: string[], slot: { name?: string } | null): void {
  for (const id of ids) {
    if (isVirtualId(id)) throw new Refusal(INSTANCE_LAYERS);
    const node = doc.rawNode(id);
    if (!node) throw new Refusal(`No node ${id}.`);
    if (node.type !== "frame" || node.instance || node.component || node.componentSet)
      throw new Refusal(`${node.name} can't be a slot: slots are plain frames inside a main component.`);
    if (slot && !mainAncestor(doc, id))
      throw new Refusal(`${node.name} isn't inside a main component, so it can't be a slot.`);
  }
  doc.transact(() => {
    for (const id of ids) {
      if (!slot) {
        doc.ynode(id).delete("slot");
        continue;
      }
      const name = (slot.name ?? doc.rawNode(id)?.name ?? "Slot").trim().slice(0, 50) || "Slot";
      doc.ynode(id).set("slot", { name });
    }
  });
}

/** Slot content keys follow layers to another component, like overrides; content with no matching slot stays put. */
function translateSlots(doc: CanvasDoc, instanceId: string, prefix: string, mapping: Map<string, string>) {
  for (const id of doc.rawChildIds(instanceId)) {
    const slotOf = doc.rawNode(id)?.slotOf;
    if (slotOf === undefined || (prefix && !slotOf.startsWith(prefix))) continue;
    const rest = slotOf.slice(prefix.length);
    const head = rest.split(PATH_SEP)[0] as string;
    const mapped = mapping.get(head);
    if (mapped) doc.ynode(id).set("slotOf", prefix + mapped + rest.slice(head.length));
  }
}

function instanceRef(doc: CanvasDoc, id: string): string {
  const ref = doc.node(id)?.instance?.componentId;
  if (!ref) throw new Refusal(`${doc.node(id)?.name ?? id} is not an instance.`);
  return ref;
}

/**
 * Swaps the component an instance shows. Overrides follow layers that match by name, as in Figma, so switching
 * between variants keeps text and visibility changes. Inside another instance the swap is that instance's override.
 */
export function swapInstance(doc: CanvasDoc, id: string, ref: string): void {
  const current = instanceRef(doc, id);
  const next = findMain(doc.componentSource, ref);
  if (!next) throw new Refusal(`No component ${ref}.`);
  if (current === ref) return;
  const { instanceId, key } = overrideTarget(doc, id);
  const parent = doc.rawNode(instanceId)?.parentId ?? null;
  if (!doc.canPlaceInstance(ref, parent)) throw new Refusal("An instance can't go inside its own main.");
  const old = findMain(doc.componentSource, current);
  const mapping = old ? matchLayers(old.scope, old.node.id, next.scope, next.node.id) : new Map<string, string>();
  doc.transact(() => {
    const overrides = doc.overridesY(instanceId);
    if (!key) {
      const entries = Array.from(overrides.entries()) as [string, unknown][];
      for (const name of Array.from(overrides.keys())) overrides.delete(name);
      for (const [name, value] of translateOverrides(entries, mapping)) overrides.set(name, value);
      translateSlots(doc, instanceId, "", mapping);
      doc.ynode(instanceId).set("componentId", ref);
      // A name that followed the old component follows the new one.
      if (old && doc.rawNode(instanceId)?.name === instanceName(old)) doc.rename(instanceId, instanceName(next));
      return;
    }
    // Overrides stored under the nested instance follow its layers to the new component.
    const prefix = `${key}${PATH_SEP}`;
    const under = (Array.from(overrides.entries()) as [string, unknown][]).filter(([name]) => name.startsWith(prefix));
    for (const [name] of under) overrides.delete(name);
    const moved = translateOverrides(
      under.map(([name, value]) => [name.slice(prefix.length), value] as [string, unknown]),
      mapping,
    );
    for (const [name, value] of moved) overrides.set(prefix + name, value);
    translateSlots(doc, instanceId, prefix, mapping);
    const original = doc.node(id)?.source?.mainId;
    const own = original ? originalRef(doc, id) : null;
    const flat = overrideFieldKey(key, "swap");
    if (own === ref) overrides.delete(flat);
    else overrides.set(flat, ref);
  });
}

/** The ref a nested instance has in its main, before any swap. */
function originalRef(doc: CanvasDoc, id: string): string | null {
  const node = doc.node(id);
  const parentInstance = node?.parentId ? innermostInstance(doc, node.parentId) : null;
  if (!node?.source || !parentInstance) return null;
  const main = findMain(doc.componentSource, parentInstance.ref);
  const own = main?.scope.node(node.source.mainId)?.instance?.componentId;
  return own ? qualifyRef(own, main?.scope.library ?? null) : null;
}

/** The nearest instance at or above `id`, and its ref. */
function innermostInstance(doc: CanvasDoc, id: string): { id: string; ref: string } | null {
  for (const nodeId of [id, ...doc.ancestorIds(id)]) {
    const ref = doc.node(nodeId)?.instance?.componentId;
    if (ref) return { id: nodeId, ref };
  }
  return null;
}

/** Where a layer's main is: the component ref and the main's layer it draws (the main itself for an instance). */
export function mainOf(doc: CanvasDoc, id: string): { ref: string; nodeId: string; library: string | null } | null {
  const node = doc.node(id);
  if (!node) return null;
  if (node.instance) {
    const { library, id: nodeId } = parseRef(node.instance.componentId);
    return { ref: node.instance.componentId, nodeId, library };
  }
  if (!node.source || !node.parentId) return null;
  const owner = innermostInstance(doc, node.parentId);
  if (!owner) return null;
  return { ref: owner.ref, nodeId: node.source.mainId, library: parseRef(owner.ref).library };
}

/** Every instance stored in this file whose component is `ref`. With a shell, only this page's. */
export function instancesOf(doc: CanvasDoc, ref: string): string[] {
  const out: string[] = [];
  for (const [id, map] of doc.nodesMap.entries()) if (map.get("componentId") === ref) out.push(id);
  return out;
}

/**
 * How many instances of `ref` the file has: this doc's, and with a shell, every other page's from its meta (which
 * runs a second or so behind that page's edits).
 */
export function instanceCount(doc: CanvasDoc, ref: string): number {
  let count = instancesOf(doc, ref).length;
  const shell = doc.shell;
  if (!shell) return count;
  for (const page of shell.pages()) if (page.id !== doc.pageId) count += shell.pageMeta(page.id)?.usage[ref] ?? 0;
  return count;
}

/**
 * Select matching layers: for a main, every instance of it; for a layer inside an instance (or a main's layer), the
 * same layer in every instance of that component.
 */
export function matchingLayers(doc: CanvasDoc, id: string): string[] {
  const node = doc.node(id);
  if (!node) return [];
  if (node.component) return instancesOf(doc, id);
  if (node.source) {
    const { instanceId, key } = splitVirtualId(id);
    const ref = doc.rawNode(instanceId)?.instance?.componentId;
    if (!ref) return [id];
    return instancesOf(doc, ref)
      .map((other) => `${other}${PATH_SEP}${key}`)
      .filter((other) => doc.has(other));
  }
  if (node.instance) return instancesOf(doc, node.instance.componentId);
  const main = mainAncestor(doc, id);
  if (!main) return [id];
  return [
    id,
    ...instancesOf(doc, main)
      .map((other) => `${other}${PATH_SEP}${id}`)
      .filter((other) => doc.has(other)),
  ];
}

// ---- Variants ----

/** The variants of the set a main belongs to, read where the main lives. */
function setOf(scope: Scope, mainId: string): { set: NodeData; variants: NodeData[] } | null {
  const parentId = scope.node(mainId)?.parentId;
  const set = parentId ? scope.node(parentId) : null;
  if (!set?.componentSet) return null;
  const variants = scope
    .children(set.id)
    .map((id) => scope.node(id))
    .filter((node): node is NodeData => !!node?.component);
  return { set, variants };
}

export type VariantInfo = {
  setId: string;
  setName: string;
  properties: VariantProperty[];
  values: Record<string, string>;
  /** Each variant's ref and values, for pickers. */
  variants: { ref: string; name: string; values: Record<string, string> }[];
};

export function variantInfo(doc: CanvasDoc, ref: string): VariantInfo | null {
  const main = findMain(doc.componentSource, ref);
  if (!main) return null;
  const found = setOf(main.scope, main.node.id);
  if (!found) return null;
  return {
    setId: qualifyRef(found.set.id, main.scope.library),
    setName: found.set.name,
    properties: variantProperties(found.variants),
    values: main.node.component?.variant ?? {},
    variants: found.variants.map((variant) => ({
      ref: qualifyRef(variant.id, main.scope.library),
      name: variant.name,
      values: variant.component?.variant ?? {},
    })),
  };
}

/** Switches an instance to the variant with `prop` set to `value`, keeping its other values where it can. */
export function setVariant(doc: CanvasDoc, id: string, prop: string, value: string): void {
  const ref = instanceRef(doc, id);
  const main = findMain(doc.componentSource, ref);
  const found = main ? setOf(main.scope, main.node.id) : null;
  if (!main || !found) throw new Refusal("This instance's component has no variants.");
  const variant = pickVariant(found.variants, main.node.component?.variant ?? {}, prop, value);
  if (!variant) throw new Refusal(`No variant with ${prop} set to ${value}.`);
  swapInstance(doc, id, qualifyRef(variant.id, main.scope.library));
}

/**
 * Combine as variants: wraps mains (siblings) in a component set. Each variant's values come from its name
 * ("Size=Large, State=Hover"), or it becomes one value of "Property 1".
 */
export function combineAsVariants(doc: CanvasDoc, ids: string[], options: { name?: string } = {}): string {
  const roots = doc.roots(ids);
  const nodes = roots.map((id) => doc.requireNode(id));
  if (nodes.length < 1 || nodes.some((node) => !node.component))
    throw new Refusal("Select main components to combine as variants.");
  if (nodes.some((node) => node.parentId && doc.rawNode(node.parentId)?.componentSet))
    throw new Refusal("Those components are already variants.");
  const first = nodes[0] as NodeData;
  return doc.transact(() => {
    const styles: StyleInput = { ...COMPONENT_SET_STYLES };
    if (first.parentId === null) Object.assign(styles, { left: first.styles.left, top: first.styles.top });
    else if (first.styles.position === "absolute")
      Object.assign(styles, { position: "absolute", left: first.styles.left, top: first.styles.top });
    const name = options.name ?? commonName(nodes.map((node) => node.name));
    const setId = doc.wrapInFrame(roots, { name, styles });
    doc.ynode(setId).set("componentSet", {});
    // A lone plain main (Add variant on a component) names the set, so it is the Default variant, not one called
    // after the set.
    const lone = nodes.length === 1 && !first.name.includes("=") && !first.name.includes("/");
    for (const node of nodes) {
      // "Button/Primary" is the Primary variant of Button.
      const values = lone
        ? { "Property 1": "Default" }
        : parseVariantName(node.name.includes("/") ? node.name.slice(node.name.indexOf("/") + 1) : node.name);
      doc.ynode(node.id).set("component", { ...node.component, variant: values });
      doc.rename(node.id, variantName(values));
      doc.updateStyles(node.id, { position: null, left: null, top: null });
    }
    return setId;
  });
}

/**
 * A set's name from its variants' names: their shared "Button/" prefix, or the first plain name. A name made of
 * variant values ("Size=Large") says nothing about the component, so it never names the set.
 */
function commonName(names: string[]): string {
  const prefixes = names.map((name) => (name.includes("/") ? name.split("/")[0]?.trim() : null));
  const prefix = prefixes[0];
  if (prefix && prefixes.every((each) => each === prefix)) return prefix;
  return names.find((name) => !name.includes("=") && !name.includes("/"))?.trim() || "Component";
}

/** Adds a variant to a set: a copy of `fromId` (or the set's last variant) with the next free value. */
export function addVariant(doc: CanvasDoc, setOrVariantId: string): string {
  const node = doc.requireNode(setOrVariantId);
  const setId = node.componentSet ? node.id : node.parentId;
  const set = setId ? doc.rawNode(setId) : null;
  if (!set?.componentSet || !setId) throw new Refusal("Select a component set or one of its variants.");
  const variants = doc.rawChildIds(setId).filter((id) => doc.rawNode(id)?.component);
  const from = node.component ? node.id : variants[variants.length - 1];
  if (!from) throw new Refusal("This set has no variants to copy.");
  return doc.transact(() => {
    const copy = doc.duplicateNodes([from]).ids[0] as string;
    const values = { ...(doc.rawNode(from)?.component?.variant ?? { "Property 1": "Default" }) };
    const props = variantProperties(variants.map((id) => doc.requireNode(id)));
    const last = Object.keys(values).pop() ?? "Property 1";
    const taken = new Set(props.find((prop) => prop.name === last)?.options ?? []);
    let n = taken.size + 1;
    while (taken.has(`Variant ${n}`)) n++;
    values[last] = `Variant ${n}`;
    const def = doc.rawNode(copy)?.component ?? {};
    doc.ynode(copy).set("component", { ...def, variant: values });
    doc.rename(copy, variantName(values));
    return copy;
  });
}

/** Changes one variant's values (renaming it to match). */
export function setVariantValues(doc: CanvasDoc, mainId: string, values: Record<string, string>): void {
  const node = doc.rawNode(mainId);
  if (!node?.component || !node.parentId || !doc.rawNode(node.parentId)?.componentSet)
    throw new Refusal("Only variants in a component set have variant values.");
  const clean: Record<string, string> = {};
  for (const [prop, value] of Object.entries(values)) {
    const key = cleanVariantPart(prop);
    if (key) clean[key] = cleanVariantPart(value) || "Default";
  }
  doc.transact(() => writeVariant(doc, node, clean));
}

/** A variant property's name or value as it can sit in a layer name: no "=" or "," (they separate the pairs). */
function cleanVariantPart(text: string): string {
  return text.replace(/[=,]/g, " ").replace(/\s+/g, " ").trim();
}

/** The variants in a component set, or a refusal when `setId` is not one. */
function setVariants(doc: CanvasDoc, setId: string): NodeData[] {
  if (!doc.rawNode(setId)?.componentSet) throw new Refusal("Select a component set.");
  return doc
    .rawChildIds(setId)
    .map((id) => doc.rawNode(id))
    .filter((node): node is NodeData => !!node?.component);
}

/** Writes one variant's values and renames it to match. */
function writeVariant(doc: CanvasDoc, variant: NodeData, values: Record<string, string>): void {
  doc.ynode(variant.id).set("component", { ...variant.component, variant: values });
  doc.rename(variant.id, variantName(values));
}

/** Renames a variant property on every variant in a set ("Property 1" to "Size"), keeping values and order. */
export function renameVariantProperty(doc: CanvasDoc, setId: string, from: string, to: string): void {
  const name = cleanVariantPart(to);
  const variants = setVariants(doc, setId);
  if (!name || name === from) return;
  if (variantProperties(variants).some((prop) => prop.name === name))
    throw new Refusal(`This set already has a property called ${name}.`);
  doc.transact(() => {
    for (const variant of variants) {
      const values = variant.component?.variant ?? {};
      if (!(from in values)) continue;
      writeVariant(
        doc,
        variant,
        Object.fromEntries(Object.entries(values).map(([prop, value]) => [prop === from ? name : prop, value])),
      );
    }
  });
}

/** Adds a variant property to every variant in a set, each starting at `value`; returns the name it got. */
export function addVariantProperty(doc: CanvasDoc, setId: string, name?: string, value = "Default"): string {
  const variants = setVariants(doc, setId);
  const taken = new Set(variantProperties(variants).map((prop) => prop.name));
  let prop = cleanVariantPart(name ?? "");
  if (!prop || taken.has(prop)) {
    let n = taken.size + 1;
    while (taken.has(`Property ${n}`)) n++;
    prop = `Property ${n}`;
  }
  const start = cleanVariantPart(value) || "Default";
  doc.transact(() => {
    for (const variant of variants)
      writeVariant(doc, variant, { ...(variant.component?.variant ?? {}), [prop]: start });
  });
  return prop;
}

/**
 * Renames a layer. A variant renamed to "Size=Large, State=Hover" takes those values, as in Figma, so its name and
 * its variant values never disagree.
 */
export function renameLayer(doc: CanvasDoc, id: string, name: string): void {
  const node = isVirtualId(id) ? null : doc.rawNode(id);
  const inSet = !!node?.component && !!node.parentId && !!doc.rawNode(node.parentId)?.componentSet;
  if (inSet && name.includes("=")) {
    const values: Record<string, string> = {};
    for (const [prop, value] of Object.entries(parseVariantName(name))) {
      const key = cleanVariantPart(prop);
      const clean = cleanVariantPart(value);
      if (key && clean) values[key] = clean;
    }
    if (Object.keys(values).length) {
      setVariantValues(doc, id, values);
      return;
    }
  }
  doc.rename(id, name);
}

/** A main's or a component set's description, shown in Assets and to agents (list_components). */
export function describeComponent(doc: CanvasDoc, id: string, description: string): void {
  const node = doc.rawNode(id);
  const key = node?.component ? "component" : node?.componentSet ? "componentSet" : null;
  if (!node || !key) throw new Refusal("Only main components and component sets have descriptions.");
  const clean = description.trim().slice(0, 1000);
  const current = (node[key] ?? {}) as { description?: string };
  const next: { description?: string } = { ...current };
  if (clean) next.description = clean;
  else delete next.description;
  doc.transact(() => doc.ynode(id).set(key, next));
}

// ---- Component properties ----

/** Adds a property to a main: a boolean (shows or hides its targets), a text, or an instance swap. */
export function addComponentProperty(
  doc: CanvasDoc,
  mainId: string,
  property: { name: string; type: ComponentPropertyType; targets: string[] },
): string {
  const main = doc.rawNode(mainId);
  if (!main?.component) throw new Refusal("Properties go on a main component.");
  const inside = new Set(doc.rawSubtreeIds(mainId));
  for (const target of property.targets) {
    const node = doc.rawNode(target);
    if (!node || !inside.has(target) || target === mainId)
      throw new Refusal(`${target} is not a layer of this component.`);
    if (property.type === "text" && node.type !== "text") throw new Refusal(`${node.name} is not a text layer.`);
    if (property.type === "instance" && !node.instance) throw new Refusal(`${node.name} is not an instance.`);
  }
  const name = property.name.trim().slice(0, 50) || "Property";
  const existing = main.component.properties ?? [];
  if (existing.some((prop) => prop.name === name))
    throw new Refusal(`This component already has a property named ${name}.`);
  const id = newId();
  doc.transact(() => {
    doc.ynode(mainId).set("component", {
      ...main.component,
      properties: [...existing, { id, name, type: property.type, targets: [...property.targets] }],
    });
  });
  return id;
}

export function updateComponentProperty(
  doc: CanvasDoc,
  mainId: string,
  propertyId: string,
  patch: { name?: string; targets?: string[] } | null,
): void {
  const main = doc.rawNode(mainId);
  const properties = main?.component?.properties ?? [];
  if (!main?.component || !properties.some((prop) => prop.id === propertyId)) throw new Refusal("No such property.");
  const next = patch
    ? properties.map((prop) =>
        prop.id === propertyId
          ? {
              ...prop,
              ...(patch.name ? { name: patch.name.trim().slice(0, 50) } : {}),
              ...(patch.targets ? { targets: patch.targets } : {}),
            }
          : prop,
      )
    : properties.filter((prop) => prop.id !== propertyId);
  doc.transact(() => doc.ynode(mainId).set("component", { ...main.component, properties: next }));
}

export type PropertyValue = { property: ComponentProperty; value: string | boolean };

/**
 * A main's component properties, and for a variant those its sibling variants define too: like Figma's, a set's
 * properties belong to the whole set, so switching variants never loses one. A sibling's property drives the layers
 * of this variant that match its targets by name.
 */
function propertiesOf(main: { scope: Scope; node: NodeData }): ComponentProperty[] {
  const own = main.node.component?.properties ?? [];
  const found = setOf(main.scope, main.node.id);
  if (!found) return own;
  const out = [...own];
  for (const variant of found.variants) {
    if (variant.id === main.node.id) continue;
    let mapping: Map<string, string> | null = null;
    for (const property of variant.component?.properties ?? []) {
      if (out.some((each) => each.name === property.name)) continue;
      mapping ??= matchLayers(main.scope, variant.id, main.scope, main.node.id);
      const targets = property.targets
        .map((target) => mapping?.get(target))
        .filter((target): target is string => !!target);
      if (targets.length) out.push({ ...property, targets });
    }
  }
  return out;
}

/** An instance's component properties and their values (the main's own values where not overridden). */
export function instanceProperties(doc: CanvasDoc, id: string): PropertyValue[] {
  const ref = instanceRef(doc, id);
  const main = findMain(doc.componentSource, ref);
  const out: PropertyValue[] = [];
  for (const property of main ? propertiesOf(main) : []) {
    const target = property.targets[0];
    const layer = target ? doc.node(`${id}${PATH_SEP}${target}`) : null;
    if (!layer) continue;
    if (property.type === "text") out.push({ property, value: layer.text ?? "" });
    else if (property.type === "boolean") out.push({ property, value: !layer.hidden });
    else out.push({ property, value: layer.instance?.componentId ?? "" });
  }
  return out;
}

/** Sets a component property on an instance, by the property's id or name: overrides on each of its layers. */
export function setInstanceProperty(doc: CanvasDoc, id: string, property: string, value: string | boolean): void {
  const found = instanceProperties(doc, id).find(
    (entry) => entry.property.id === property || entry.property.name === property,
  );
  if (!found) throw new Refusal(`This instance has no property ${property}.`);
  doc.transact(() => {
    for (const target of found.property.targets) {
      const layer = `${id}${PATH_SEP}${target}`;
      if (!doc.has(layer)) continue;
      if (found.property.type === "text") doc.setText(layer, String(value));
      else if (found.property.type === "boolean") doc.setHidden([layer], !value);
      else swapInstance(doc, layer, String(value));
    }
  });
}

// ---- Listing ----

function infoOf(node: NodeData, scope: Scope, pageId: string): ComponentInfo {
  const set = node.parentId ? scope.node(node.parentId) : null;
  const inSet = !!set?.componentSet;
  return {
    ref: qualifyRef(node.id, scope.library),
    id: node.id,
    name: inSet && set ? `${set.name} / ${node.name}` : node.name,
    description: node.component?.description ?? "",
    pageId,
    setId: inSet && set ? set.id : null,
    setName: inSet && set ? set.name : null,
    variant: node.component?.variant ?? null,
    library: scope.library,
  };
}

/** This file's components, page by page in layer order, then each library's. */
export function listComponents(doc: CanvasDoc, options: { libraries?: boolean } = {}): ComponentInfo[] {
  const out: ComponentInfo[] = [];
  const scope = doc.componentSource.doc;
  for (const page of doc.pages()) {
    // A page doc with a shell (shell.ts) lists other pages' mains from the shell's index, top by top.
    if (doc.shell && page.id !== doc.pageId) {
      const tops = [...doc.shell.mainsOn(page.id).values()]
        .map((entry) => ({ entry, top: entry.nodes[0] as NodeData }))
        .filter(({ top }) => !!top)
        .sort((a, b) => byIndex(a.top, b.top));
      for (const { entry } of tops) {
        const elsewhere = nodesScope(entry, null);
        const walk = (id: string) => {
          const node = elsewhere.node(id);
          if (!node) return;
          if (node.component) out.push(infoOf(node, elsewhere, page.id));
          else if (!node.instance) for (const child of elsewhere.children(id)) walk(child);
        };
        walk((entry.nodes[0] as NodeData).id);
      }
      continue;
    }
    const walk = (parentId: string | null) => {
      for (const id of doc.rawChildIds(parentId, page.id)) {
        const node = doc.rawNode(id);
        if (!node) continue;
        if (node.component) out.push(infoOf(node, scope, page.id));
        else if (!node.instance) walk(id);
      }
    };
    walk(null);
  }
  if (options.libraries === false) return out;
  for (const copy of libraries(doc)) {
    const lib = doc.componentSource.library(copy.fileId);
    if (!lib) continue;
    for (const node of copy.nodes) if (node.component) out.push(infoOf(node, lib, ""));
  }
  return out;
}

// ---- Libraries ----

export function libraries(doc: CanvasDoc): LibraryCopy[] {
  return Array.from(doc.librariesMap.values()).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * This file's components as a library version: every main and component set with everything under them, and the
 * file's tokens. Instances of other libraries inside them are detached in the copy, since a file using this
 * library may not have those.
 */
export function buildLibrary(
  doc: CanvasDoc,
  meta: { fileId: string; name: string; version: number; publishedAt: number },
): LibraryCopy {
  // A page doc (shell.ts) holds one page: the other pages' mains come from the shell's index, so publishing never
  // needs the whole file.
  const scratch = doc.shell
    ? new CanvasDoc(
        docFromNodes([
          ...doc.allNodes(),
          ...doc.shell
            .pages()
            .filter((page) => page.id !== doc.pageId)
            .flatMap((page) => [...(doc.shell?.mainsOn(page.id).values() ?? [])].flatMap((entry) => entry.nodes)),
        ]),
      )
    : new CanvasDoc(docFromSnapshot(toSnapshot(doc)));
  const tops: string[] = [];
  for (const node of scratch.allNodes()) {
    if (!node.component && !node.componentSet) continue;
    const parent = node.parentId ? scratch.rawNode(node.parentId) : null;
    if (node.component && parent?.componentSet) continue;
    if (scratch.ancestorIds(node.id).some((id) => scratch.rawNode(id)?.component)) continue;
    tops.push(node.id);
  }
  const ids = tops.flatMap((id) => scratch.rawSubtreeIds(id));
  for (const id of ids) {
    const ref = scratch.rawNode(id)?.instance?.componentId;
    if (ref && parseRef(ref).library) scratch.detach(id);
  }
  const nodes = tops.flatMap((id) => scratch.rawSubtreeIds(id)).map((id) => scratch.rawNode(id) as NodeData);
  // The copy's top nodes have no parent there; their own page and place don't matter to anyone using them.
  const topSet = new Set(tops);
  for (const node of nodes) {
    if (topSet.has(node.id)) node.parentId = null;
    if (node.instance)
      for (const override of Object.values(node.instance.overrides))
        if (override.swap && parseRef(override.swap).library) delete override.swap;
  }
  return { ...meta, nodes, tokens: doc.tokens() };
}

/** The refs a library copy offers. */
function refsOf(copy: LibraryCopy): Set<string> {
  return new Set(copy.nodes.filter((node) => node.component).map((node) => `${copy.fileId}:${node.id}`));
}

/**
 * The refs whose instances a library change detaches: the components `previous` has and `next` lacks, or all of them
 * when the library is removed (`next` null). A paged file detaches these on every page using them first, page by
 * page, as applyLibrary and removeLibrary do on the page they run on.
 */
export function droppedLibraryRefs(previous: LibraryCopy | undefined, next: LibraryCopy | null): string[] {
  if (!previous) return [];
  const kept = next ? refsOf(next) : new Set<string>();
  return [...refsOf(previous)].filter((ref) => !kept.has(ref));
}

/**
 * Enables a library, or accepts its update: the copy replaces the old one, so instances redraw from it with their
 * overrides kept (they are keyed by the library's node ids, which don't change between versions). Instances of
 * components the new version dropped are detached first. Tokens the file lacks are added. A token the file still
 * has exactly as the previous version gave it takes the new version's values, so a library's brand colour change
 * reaches its files; one the file changed itself (a client's own theme) stays as it is. Returns how many instances
 * were detached, so the person accepting can be told.
 */
export function applyLibrary(doc: CanvasDoc, copy: LibraryCopy): { detached: number } {
  let detached = 0;
  doc.transact(() => {
    const old = doc.librariesMap.get(copy.fileId);
    if (old) {
      const kept = refsOf(copy);
      for (const ref of refsOf(old)) {
        if (kept.has(ref)) continue;
        for (const id of instancesOf(doc, ref)) {
          doc.detach(id);
          detached++;
        }
      }
    }
    doc.librariesMap.set(copy.fileId, copy);
    doc.createTokens(copy.tokens.filter((token) => !doc.token(token.name)));
    const before = new Map((old?.tokens ?? []).map((token) => [token.name, token]));
    const updates = copy.tokens.flatMap((token) => {
      const mine = doc.token(token.name);
      const was = before.get(token.name);
      if (!mine || !was || mine.type !== token.type) return [];
      const untouched = mine.light === was.light && mine.dark === was.dark && mine.description === was.description;
      const changed = mine.light !== token.light || mine.dark !== token.dark || mine.description !== token.description;
      return untouched && changed
        ? [{ name: token.name, light: token.light, dark: token.dark, description: token.description }]
        : [];
    });
    if (updates.length) doc.setTokens(updates);
  });
  return { detached };
}

/**
 * The components a new library version no longer has, by name: a whole removed set once, else each removed main
 * ("Button / Size=Small" for a variant whose set stays). Files using them get plain layers when they update.
 */
export function removedComponents(previous: Pick<LibraryCopy, "nodes">, next: Pick<LibraryCopy, "nodes">): string[] {
  const still = new Set(next.nodes.map((node) => node.id));
  const byId = new Map(previous.nodes.map((node) => [node.id, node]));
  const names: string[] = [];
  for (const node of previous.nodes) {
    if (still.has(node.id)) continue;
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (node.componentSet) names.push(node.name);
    else if (node.component && parent?.componentSet) {
      if (still.has(parent.id)) names.push(`${parent.name} / ${node.name}`);
    } else if (node.component) names.push(node.name);
  }
  return names;
}

/** Removes a library from this file. Its instances are detached first, so nothing on the canvas changes. */
export function removeLibrary(doc: CanvasDoc, fileId: string): void {
  const copy = doc.librariesMap.get(fileId);
  if (!copy) return;
  doc.transact(() => {
    for (const ref of refsOf(copy)) for (const id of instancesOf(doc, ref)) doc.detach(id);
    doc.librariesMap.delete(fileId);
  });
}

/** Instances in this file using each library, for the libraries dialog. With a shell, other pages count by meta. */
export function libraryUsage(doc: CanvasDoc): Map<string, number> {
  const out = new Map<string, number>();
  const add = (ref: string, count: number) => {
    const { library } = parseRef(ref);
    if (library) out.set(library, (out.get(library) ?? 0) + count);
  };
  for (const map of doc.nodesMap.values()) {
    const ref = map.get("componentId");
    if (typeof ref === "string") add(ref, 1);
  }
  const shell = doc.shell;
  if (shell)
    for (const page of shell.pages()) {
      if (page.id === doc.pageId) continue;
      for (const [ref, count] of Object.entries(shell.pageMeta(page.id)?.usage ?? {})) add(ref, count);
    }
  return out;
}
