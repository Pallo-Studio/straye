import { variantInfo } from "./component-ops";
import { isVirtualId } from "./components";
import { px } from "./css";
import { type CanvasDoc, INSTANCE_LAYERS, Refusal } from "./doc";
import {
  type Action,
  cleanInteractions,
  cleanPresentation,
  cleanScroll,
  type FlowStart,
  type Interaction,
  type Presentation,
  PrototypeError,
  type ScrollBehavior,
} from "./prototype-model";
import type { NodeData } from "./types";

// Prototyping on the doc: the writes the editor, the MCP tools and tests make, each one transaction (so one undo
// step, synced like any edit), and the reads the player and the noodles on the canvas need. The values themselves
// are checked in prototype-model.ts; here they are checked against the file (destinations exist and fit).

/** A flow as the player and list_flows show it: its starting frame and name. */
export type Flow = { id: string; name: string; description: string; pageId: string };

/** Runs a check that throws PrototypeError, as a Refusal the editor toasts and the MCP tools return. */
function checked<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof PrototypeError) throw new Refusal(error.message);
    throw error;
  }
}

/** The top-level frame holding a node (itself for a top-level frame), or null when it isn't in a frame. */
export function screenOf(doc: CanvasDoc, id: string): string | null {
  if (!doc.has(id)) return null;
  const top = doc.topLevelOf(id);
  return doc.isArtboard(top) ? top : null;
}

/** Why an action can't run from `node`, or null when its destination is fine. */
export function actionProblem(doc: CanvasDoc, node: NodeData, action: Action): string | null {
  if (action.type === "navigate" || action.type === "openOverlay" || action.type === "swapOverlay") {
    const target = doc.node(action.destinationId);
    if (!target) return `No node ${action.destinationId} to go to.`;
    if (!doc.isArtboard(target.id))
      return `${action.type} goes to a top-level frame, and "${target.name}" is inside another frame.`;
    if (target.pageId !== node.pageId) return `"${target.name}" is on another page: prototypes stay on one page.`;
    return null;
  }
  if (action.type === "scrollTo") {
    const target = doc.node(action.destinationId);
    if (!target) return `No node ${action.destinationId} to scroll to.`;
    const screen = screenOf(doc, node.id);
    if (!screen || screenOf(doc, target.id) !== screen)
      return `Scroll to goes to a layer in the same top-level frame, and "${target.name}" is in another one.`;
    return null;
  }
  if (action.type === "changeTo") {
    const ref = node.instance?.componentId ?? (node.component ? node.id : null);
    if (!ref) return "Change to works on instances of a component with variants, and on the variants themselves.";
    const info = variantInfo(doc, ref);
    if (!info) return `"${node.name}" has no variants to change to.`;
    if (!info.variants.some((variant) => variant.ref === action.variantId))
      return `${action.variantId} is not a variant of ${info.setName}. Its variants: ${info.variants
        .map((variant) => `${variant.name} (${variant.ref})`)
        .join(", ")}.`;
    return null;
  }
  if (action.type === "setEmbedInput") {
    const target = doc.node(action.targetId);
    if (!target) return `No node ${action.targetId} to set an input on.`;
    if (!target.embed)
      return `"${target.name}" has no embed: setEmbedInput sets an input of a layer's Rive or Spline embed.`;
    if (target.embed.kind === "rive" && typeof action.value === "string")
      return `"${target.name}" plays a Rive file, whose inputs take a number or true or false, not text.`;
    if (target.embed.kind === "spline" && action.value === undefined && !/^[A-Za-z]+:.+/.test(action.input))
      return `A Spline event is emitted on an object, like "mouseDown:Cube". Give a value to set the variable "${action.input}".`;
    const screen = screenOf(doc, node.id);
    if (!screen || screenOf(doc, target.id) !== screen)
      return `setEmbedInput works on an embed in the same top-level frame, and "${target.name}" is in another one.`;
    return null;
  }
  return null;
}

/**
 * Replaces a node's interactions (an empty list removes them). Each is checked, its destinations against the file.
 * Layers inside an instance take theirs from the main; the instance itself can have its own, which replace its
 * main's for the same trigger.
 */
export function setInteractions(doc: CanvasDoc, id: string, input: unknown): Interaction[] {
  const node = doc.node(id);
  if (!node) throw new Refusal(`No node ${id}.`);
  if (isVirtualId(id)) throw new Refusal(INSTANCE_LAYERS);
  const interactions = checked(() => cleanInteractions(input));
  for (const interaction of interactions) {
    // An embed's events reach the layer holding the embed (embed.ts).
    if (interaction.trigger.type === "embedEvent" && !node.embed)
      throw new Refusal(
        `"${node.name}" has no embed: an embedEvent trigger goes on the layer holding the Rive or Spline embed.`,
      );
    for (const action of interaction.actions) {
      const problem = actionProblem(doc, node, action);
      if (problem) throw new Refusal(problem);
    }
  }
  doc.transact(() => {
    const map = doc.ynode(id);
    if (interactions.length) map.set("interactions", interactions);
    else map.delete("interactions");
  });
  return interactions;
}

/** The interactions a node has as stored (an instance's own, without those it inherits from its main). */
export function ownInteractions(doc: CanvasDoc, id: string): Interaction[] {
  if (isVirtualId(id)) return [];
  return doc.rawNode(id)?.interactions ?? [];
}

/** Merges into each node's scroll behaviour; null clears it. */
export function setScrollBehavior(doc: CanvasDoc, ids: string[], patch: Partial<ScrollBehavior> | null): void {
  for (const id of ids) if (isVirtualId(id)) throw new Refusal(INSTANCE_LAYERS);
  doc.transact(() => {
    for (const id of ids) {
      const map = doc.ynode(id);
      const next = patch
        ? checked(() => cleanScroll({ ...(map.get("scroll") as object | undefined), ...patch }))
        : null;
      if (next) map.set("scroll", next);
      else map.delete("scroll");
    }
  });
}

function requireScreen(doc: CanvasDoc, id: string, what: string): NodeData {
  const node = doc.node(id);
  if (!node) throw new Refusal(`No node ${id}.`);
  if (!doc.isArtboard(id)) throw new Refusal(`${what} go on top-level frames, and "${node.name}" is inside a frame.`);
  return node;
}

/** Makes a top-level frame a flow's starting point (null removes it). A new flow is named "Flow N". */
export function setFlowStart(doc: CanvasDoc, frameId: string, flow: Partial<FlowStart> | null): FlowStart | null {
  const node = requireScreen(doc, frameId, "Flow starting points");
  if (!flow) {
    doc.transact(() => doc.ynode(frameId).delete("flowStart"));
    return null;
  }
  const current = node.flowStart;
  const name =
    (flow.name ?? current?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || nextFlowName(doc, node.pageId);
  const next: FlowStart = { name };
  const description = (flow.description ?? current?.description ?? "").trim().slice(0, 500);
  if (description) next.description = description;
  doc.transact(() => doc.ynode(frameId).set("flowStart", next));
  return next;
}

function nextFlowName(doc: CanvasDoc, pageId: string): string {
  const taken = new Set(listFlows(doc, pageId).map((flow) => flow.name));
  let n = taken.size + 1;
  while (taken.has(`Flow ${n}`)) n++;
  return `Flow ${n}`;
}

/** Merges into a top-level frame's presentation settings (device, backdrop); null clears them. */
export function setPresentation(doc: CanvasDoc, frameId: string, patch: Partial<Presentation> | null): void {
  requireScreen(doc, frameId, "Presentation settings");
  doc.transact(() => {
    const map = doc.ynode(frameId);
    const next = patch ? checked(() => cleanPresentation({ ...(map.get("presentation") as object), ...patch })) : null;
    if (next) map.set("presentation", next);
    else map.delete("presentation");
  });
}

/** Flows on a page (or every page), in reading order: page order, then top to bottom, then left to right. */
export function listFlows(doc: CanvasDoc, pageId?: string): Flow[] {
  const pages = pageId ? [pageId] : doc.pages().map((page) => page.id);
  const out: Flow[] = [];
  for (const page of pages) {
    const frames = doc
      .childIds(null, page)
      .map((id) => doc.node(id))
      .filter((node): node is NodeData => !!node?.flowStart && node.type === "frame")
      .sort(
        (a, b) =>
          (px(a.styles.top) ?? 0) - (px(b.styles.top) ?? 0) || (px(a.styles.left) ?? 0) - (px(b.styles.left) ?? 0),
      );
    for (const node of frames)
      out.push({
        id: node.id,
        name: node.flowStart?.name ?? node.name,
        description: node.flowStart?.description ?? "",
        pageId: page,
      });
  }
  return out;
}

/** Every interaction on a page, with the node it starts from: what the canvas draws noodles for. */
export function pageInteractions(doc: CanvasDoc, pageId: string): { nodeId: string; interaction: Interaction }[] {
  const out: { nodeId: string; interaction: Interaction }[] = [];
  const visit = (id: string) => {
    const node = doc.node(id);
    if (!node) return;
    for (const interaction of node.interactions ?? []) out.push({ nodeId: id, interaction });
    for (const child of doc.childIds(id)) visit(child);
  };
  for (const id of doc.childIds(null, pageId)) visit(id);
  return out;
}

/**
 * Where presenting starts: the frame holding `nodeId` when there is one, else the page's first flow, else its first
 * top-level frame in reading order.
 */
export function startingFrame(doc: CanvasDoc, pageId: string, nodeId?: string | null): string | null {
  if (nodeId) {
    const screen = screenOf(doc, nodeId);
    if (screen) return screen;
  }
  const flow = listFlows(doc, pageId)[0];
  if (flow) return flow.id;
  const frames = doc
    .childIds(null, pageId)
    .filter((id) => doc.isArtboard(id))
    .map((id) => doc.requireNode(id))
    .sort(
      (a, b) =>
        (px(a.styles.top) ?? 0) - (px(b.styles.top) ?? 0) || (px(a.styles.left) ?? 0) - (px(b.styles.left) ?? 0),
    );
  return frames[0]?.id ?? null;
}
