import {
  type Action,
  DEFAULT_TRANSITION,
  type Interaction,
  type NodeData,
  pageInteractions,
  setInteractions,
  triggerLabel,
} from "@straye/doc";
import { useEffect } from "react";
import { type Camera, type EditorStore, type Rect, useEditor, useView } from "../store";
import { PlayIcon, TriggerIcon } from "./icons";
import { prototypeState, usePrototype } from "./state";

// The Prototype tab on the canvas (10 Prototyping, "Editor / Prototype tab"): a noodle from each layer with an
// interaction to where it goes, with its trigger at the start; flow starting points named above their frames; and
// the link handle, a circle on the selected layer's right edge that drags a new noodle to a frame (the L tool does
// the same from any layer it is pressed on).

type Point = { x: number; y: number };

const toScreen = (point: Point, camera: Camera): Point => ({
  x: point.x * camera.zoom + camera.x,
  y: point.y * camera.zoom + camera.y,
});

/** Where a noodle leaves its source and enters its destination, by which sides face each other (world units). */
export function noodleEnds(from: Rect, to: Rect): { start: Point; end: Point; axis: "x" | "y"; sign: number } {
  if (to.x >= from.x + from.width)
    return {
      start: { x: from.x + from.width, y: from.y + from.height / 2 },
      end: { x: to.x, y: to.y + Math.min(to.height / 2, 120) },
      axis: "x",
      sign: 1,
    };
  if (to.x + to.width <= from.x)
    return {
      start: { x: from.x, y: from.y + from.height / 2 },
      end: { x: to.x + to.width, y: to.y + Math.min(to.height / 2, 120) },
      axis: "x",
      sign: -1,
    };
  const down = to.y >= from.y + from.height;
  return {
    start: { x: from.x + from.width / 2, y: down ? from.y + from.height : from.y },
    end: { x: to.x + to.width / 2, y: down ? to.y : to.y + to.height },
    axis: "y",
    sign: down ? 1 : -1,
  };
}

function curve(start: Point, end: Point, axis: "x" | "y", sign: number): string {
  const span = axis === "x" ? Math.abs(end.x - start.x) : Math.abs(end.y - start.y);
  const pull = Math.max(40, span / 2) * sign;
  const c1 = axis === "x" ? { x: start.x + pull, y: start.y } : { x: start.x, y: start.y + pull };
  const c2 = axis === "x" ? { x: end.x - pull, y: end.y } : { x: end.x, y: end.y - pull };
  return `M${start.x} ${start.y} C${c1.x} ${c1.y} ${c2.x} ${c2.y} ${end.x} ${end.y}`;
}

function arrowHead(end: Point, axis: "x" | "y", sign: number): string {
  const s = 7;
  if (axis === "x")
    return `M${end.x - s * sign} ${end.y - s * 0.7} L${end.x} ${end.y} L${end.x - s * sign} ${end.y + s * 0.7}`;
  return `M${end.x - s * 0.7} ${end.y - s * sign} L${end.x} ${end.y} L${end.x + s * 0.7} ${end.y - s * sign}`;
}

/** The destination a noodle draws to: a frame, or the layer a scroll goes to. */
function destinationOf(action: Action): string | null {
  return "destinationId" in action ? action.destinationId : null;
}

export function PrototypeOverlay() {
  const store = useEditor();
  const tab = useView((view) => view.rightTab);
  const linkTool = usePrototype((view) => view.linkTool);
  const drag = usePrototype((view) => view.drag);
  const camera = useView((view) => view.camera);
  const pageId = useView((view) => view.pageId);
  const selection = useView((view) => view.selection);
  const readOnly = useView((view) => view.readOnly);
  useView((view) => view.layoutTick);
  useLinkTool(store, linkTool && !readOnly);
  const showing = tab === "prototype" || linkTool;

  const selected = new Set(selection);
  const noodles: { key: string; from: string; to: string; interaction: Interaction; active: boolean }[] = [];
  for (const { nodeId, interaction } of showing ? pageInteractions(store.doc, pageId) : []) {
    for (const [index, action] of interaction.actions.entries()) {
      const to = destinationOf(action);
      if (!to || !store.node(to)) continue;
      noodles.push({
        key: `${nodeId}:${interaction.id}:${index}`,
        from: nodeId,
        to,
        interaction,
        active: selected.has(nodeId) || selected.size === 0,
      });
    }
  }
  // A noodle's ends are measured on the canvas: artboards holding them stay mounted while noodles show, even off
  // screen (canvas/board-plan.ts), so a link from a frame scrolled out of view still draws.
  const ends = Array.from(new Set(noodles.flatMap((noodle) => [noodle.from, noodle.to])))
    .sort()
    .join(" ");
  useEffect(() => (ends ? store.pin(ends.split(" ")) : undefined), [store, ends]);
  if (!showing) return null;

  const flows = store
    .childIds(null, pageId)
    .map((id) => store.node(id))
    .filter((node): node is NodeData => !!node?.flowStart);
  const single = selection.length === 1 ? selection[0] : undefined;
  const handleRect = single && !readOnly && !drag && !store.node(single)?.source ? store.rect(single) : null;

  return (
    <>
      <svg className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
        {noodles.map((noodle) => {
          const from = store.rect(noodle.from);
          const to = store.rect(noodle.to);
          if (!from || !to) return null;
          const { start, end, axis, sign } = noodleEnds(from, to);
          const a = toScreen(start, camera);
          const b = toScreen(end, camera);
          return (
            <g key={noodle.key} opacity={noodle.active ? 1 : 0.35}>
              <circle cx={a.x} cy={a.y} r={3.5} fill="var(--color-accent)" />
              <path d={curve(a, b, axis, sign)} fill="none" stroke="var(--color-accent)" strokeWidth={2} />
              <path
                d={arrowHead(b, axis, sign)}
                fill="none"
                stroke="var(--color-accent)"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          );
        })}
        {drag && <DragNoodle store={store} camera={camera} />}
      </svg>
      {noodles
        .filter((noodle) => noodle.active)
        .map((noodle) => {
          const from = store.rect(noodle.from);
          const to = store.rect(noodle.to);
          if (!from || !to) return null;
          const { start, end } = noodleEnds(from, to);
          const a = toScreen(start, camera);
          const b = toScreen(end, camera);
          return (
            <span
              key={`${noodle.key}:pill`}
              title={triggerLabel(noodle.interaction.trigger)}
              className="absolute flex h-5 -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-full bg-accent pr-[7px] pl-[5px] text-[11px] leading-[14px] font-semibold whitespace-nowrap text-white shadow-[0_1px_2px_rgb(14_18_27/0.16)]"
              style={{ left: (a.x + b.x) / 2, top: (a.y + b.y) / 2 }}
            >
              <TriggerIcon trigger={noodle.interaction.trigger} size={11} />
              {shortTrigger(noodle.interaction)}
            </span>
          );
        })}
      {flows.map((frame) => {
        const rect = store.rect(frame.id);
        if (!rect) return null;
        const at = toScreen({ x: rect.x, y: rect.y }, camera);
        return (
          <span
            key={`flow:${frame.id}`}
            className="absolute flex h-5 items-center gap-1 rounded-full bg-accent-tint pr-2 pl-1.5 text-[11px] leading-[14px] font-semibold whitespace-nowrap text-accent-text shadow-[0_0_0_1px_var(--color-accent-line)]"
            style={{ left: at.x, top: at.y - 46 }}
          >
            <PlayIcon size={10} filled />
            {frame.flowStart?.name}
          </span>
        );
      })}
      {drag?.target && <TargetOutline store={store} id={drag.target} camera={camera} />}
      {handleRect && single && (
        <LinkHandle
          store={store}
          id={single}
          at={toScreen({ x: handleRect.x + handleRect.width, y: handleRect.y + handleRect.height / 2 }, camera)}
        />
      )}
    </>
  );
}

function shortTrigger(interaction: Interaction): string {
  switch (interaction.trigger.type) {
    case "click":
      return "Click";
    case "hover":
      return "Hover";
    case "press":
      return "Press";
    case "afterDelay":
      return `${interaction.trigger.delay} ms`;
    case "key":
      return triggerLabel(interaction.trigger).replace(/^Key /, "");
    case "embedEvent":
      return interaction.trigger.name;
  }
}

function DragNoodle({ store, camera }: { store: EditorStore; camera: Camera }) {
  const drag = prototypeState(store).view.drag;
  if (!drag) return null;
  const from = store.rect(drag.from);
  if (!from) return null;
  const target = drag.target ? store.rect(drag.target) : null;
  const point = { x: drag.x, y: drag.y };
  const ends = noodleEnds(from, target ?? { ...point, width: 0, height: 0 });
  const a = toScreen(ends.start, camera);
  const b = toScreen(target ? ends.end : point, camera);
  return (
    <g>
      <circle cx={a.x} cy={a.y} r={3.5} fill="var(--color-accent)" />
      <path d={curve(a, b, ends.axis, ends.sign)} fill="none" stroke="var(--color-accent)" strokeWidth={2} />
      <circle cx={b.x} cy={b.y} r={4} fill="var(--color-card)" stroke="var(--color-accent)" strokeWidth={2} />
    </g>
  );
}

function TargetOutline({ store, id, camera }: { store: EditorStore; id: string; camera: Camera }) {
  const rect = store.rect(id);
  if (!rect) return null;
  const at = toScreen(rect, camera);
  return (
    <div
      className="absolute rounded-[2px] shadow-[0_0_0_2px_var(--color-accent)]"
      style={{ left: at.x, top: at.y, width: rect.width * camera.zoom, height: rect.height * camera.zoom }}
    />
  );
}

function LinkHandle({ store, id, at }: { store: EditorStore; id: string; at: Point }) {
  return (
    <button
      type="button"
      aria-label="Drag to a frame to link it"
      title="Drag to a frame to link it"
      className="pointer-events-auto absolute flex size-[18px] -translate-x-1/2 -translate-y-1/2 cursor-crosshair items-center justify-center rounded-full bg-card shadow-[0_0_0_2px_var(--color-accent),0_1px_3px_rgb(14_18_27/0.2)]"
      style={{ left: at.x + 14, top: at.y }}
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        startLink(store, id, event.clientX, event.clientY);
      }}
    >
      <span className="size-[6px] rounded-full bg-accent" />
    </button>
  );
}

/** The top-level frame under a client point, from the canvas's rendered nodes. */
function frameAt(store: EditorStore, clientX: number, clientY: number): string | null {
  for (const element of document.elementsFromPoint(clientX, clientY)) {
    const holder = element.closest<HTMLElement>("[data-world] [data-node-id]");
    const id = holder?.dataset.nodeId;
    if (!id) continue;
    const top = store.path(id)[0];
    const node = top ? store.node(top) : undefined;
    if (node?.type === "frame" && node.parentId === null) return node.id;
  }
  return null;
}

/** Drags a noodle from `from`; letting go over a frame links them with a click that navigates there. */
export function startLink(store: EditorStore, from: string, clientX: number, clientY: number) {
  const state = prototypeState(store);
  const move = (x: number, y: number) => {
    const world = store.toWorld(x, y);
    const target = frameAt(store, x, y);
    state.set({ drag: { from, x: world.x, y: world.y, target: target && target !== from ? target : null } });
  };
  move(clientX, clientY);
  const onMove = (event: PointerEvent) => move(event.clientX, event.clientY);
  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    const target = state.view.drag?.target ?? null;
    state.set({ drag: null });
    if (target) link(store, from, target);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

/** Adds "on click, navigate to `to`" to a layer (or points its existing click there), then opens it to edit. */
export function link(store: EditorStore, from: string, to: string) {
  const node = store.node(from);
  if (!node) return;
  const interactions = node.interactions ?? [];
  const existing = interactions.find(
    (interaction) => interaction.trigger.type === "click" && interaction.actions[0]?.type === "navigate",
  );
  const navigate: Action = { type: "navigate", destinationId: to, transition: { ...DEFAULT_TRANSITION } };
  const next = existing
    ? interactions.map((interaction) =>
        interaction === existing
          ? {
              ...interaction,
              actions: [
                {
                  ...navigate,
                  transition: (interaction.actions[0] as { transition: typeof DEFAULT_TRANSITION }).transition,
                },
                ...interaction.actions.slice(1),
              ],
            }
          : interaction,
      )
    : [...interactions, { trigger: { type: "click" }, actions: [navigate] }];
  store.edit((doc) => setInteractions(doc, from, next));
  store.checkpoint();
  const saved = store.node(from)?.interactions ?? [];
  const edited = existing ? saved.find((interaction) => interaction.id === existing.id) : saved.at(-1);
  store.select([from]);
  store.set({ rightTab: "prototype" });
  prototypeState(store).set({ editing: edited ? { nodeId: from, interactionId: edited.id } : null });
}

/**
 * The L tool: pressing on any layer starts a noodle from it. It listens before the canvas does (capture phase), so
 * selection and dragging don't start underneath.
 */
function useLinkTool(store: EditorStore, on: boolean) {
  useEffect(() => {
    const canvas = store.viewport;
    if (!on || !canvas) return;
    canvas.style.cursor = "crosshair";
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const holder = (event.target as Element).closest<HTMLElement>("[data-world] [data-node-id]");
      const id = holder?.dataset.nodeId;
      if (!id) return;
      event.preventDefault();
      event.stopPropagation();
      store.select([id]);
      startLink(store, id, event.clientX, event.clientY);
    };
    canvas.addEventListener("pointerdown", onDown, true);
    return () => {
      canvas.removeEventListener("pointerdown", onDown, true);
      canvas.style.cursor = "";
    };
  }, [store, on]);
}
