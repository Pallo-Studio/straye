import { type Anchor, paths as P, type SubPath, svgPaths, type Vec } from "@straye/doc";
import { contentOrigin, frameAt } from "../canvas/layout";
import type { EditorStore, PenDraft, PointRef } from "../store";

// The pen tool (P) and path edit mode (Enter or double click on an SVG). Drawing happens in world coordinates and
// lands as one SVG node when the path is finished. Editing works on the SVG's own path data: each path element's
// screen matrix (getScreenCTM) maps its user units to the screen, so hit testing and dragging are exact whatever
// the SVG's viewBox, scale, rotation or the canvas zoom.

const HIT = 7;
const CLOSE_HIT = 9;
const DRAG = 3;

type Matrix = { a: number; b: number; c: number; d: number; e: number; f: number };

export type PathModel = { index: number; subpaths: SubPath[]; matrix: Matrix };

const apply = (m: Matrix, p: Vec): Vec => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });

function invert(m: Matrix): Matrix | null {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-12) return null;
  return {
    a: m.d / det,
    b: -m.b / det,
    c: -m.c / det,
    d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det,
    f: (m.b * m.e - m.a * m.f) / det,
  };
}

/** A vector (no translation) through a matrix: for turning a screen drag into a path-space drag. */
const applyVector = (m: Matrix, v: Vec): Vec => ({ x: m.a * v.x + m.c * v.y, y: m.b * v.x + m.d * v.y });

/** The SVG node's paths, parsed, each with its user-units-to-client matrix. */
export function readPathModels(store: EditorStore, id: string): PathModel[] {
  const node = store.node(id);
  const element = store.elements.get(id);
  if (!node?.svg || !element) return [];
  const elements = Array.from(element.querySelectorAll("path"));
  return svgPaths(node.svg).flatMap((path, index) => {
    const el = elements[index];
    const ctm = el?.getScreenCTM();
    if (!ctm) return [];
    return [
      {
        index,
        subpaths: P.parsePath(path.d),
        matrix: { a: ctm.a, b: ctm.b, c: ctm.c, d: ctm.d, e: ctm.e, f: ctm.f },
      },
    ];
  });
}

/** Anchors whose control points show: the selected ones and their neighbours. */
export function handleAnchors(models: PathModel[], selected: PointRef[]): PointRef[] {
  const out: PointRef[] = [];
  const seen = new Set<string>();
  const add = (ref: PointRef) => {
    const key = `${ref.path}:${ref.sub}:${ref.anchor}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(ref);
    }
  };
  for (const ref of selected) {
    const sub = models.find((model) => model.index === ref.path)?.subpaths[ref.sub];
    if (!sub) continue;
    const count = sub.anchors.length;
    add(ref);
    if (ref.anchor > 0 || sub.closed) add({ ...ref, anchor: (ref.anchor - 1 + count) % count });
    if (ref.anchor < count - 1 || sub.closed) add({ ...ref, anchor: (ref.anchor + 1) % count });
  }
  return out;
}

type Hit =
  | { kind: "anchor"; ref: PointRef }
  | { kind: "handle"; ref: PointRef; side: "in" | "out" }
  | { kind: "segment"; path: number; sub: number; segment: number; t: number };

/** An open path's end the pen can carry on from: which path, and the subpath's anchors in world coordinates. */
type OpenEnd = { id: string; path: number; sub: number; fromStart: boolean; anchors: Anchor[]; at: Vec };

type Gesture =
  /** `continuing`: the press picked up an existing end, so a drag pulls only its outgoing control point. */
  | { kind: "pen"; start: Vec; anchor: number; closing: boolean; moved: boolean; continuing?: boolean }
  | { kind: "points"; start: Vec; models: PathModel[]; refs: PointRef[]; moved: boolean }
  | {
      kind: "handle";
      start: Vec;
      models: PathModel[];
      ref: PointRef;
      side: "in" | "out";
      mirror: "none" | "angle" | "full";
      moved: boolean;
    };

const sameRef = (a: PointRef, b: PointRef) => a.path === b.path && a.sub === b.sub && a.anchor === b.anchor;

export class PathTools {
  private gesture: Gesture | null = null;
  private lastPress: { ref: PointRef; at: number } | null = null;

  constructor(private readonly store: EditorStore) {}

  /** Whether pointer events belong to the vector tools right now. */
  active(): boolean {
    const view = this.store.view;
    return !view.readOnly && (view.tool === "pen" || view.pathEdit !== null);
  }

  get busy(): boolean {
    return this.gesture !== null;
  }

  // ---- Pointer events (the canvas hands them here first) ----

  down(event: React.PointerEvent<HTMLElement>): boolean {
    const store = this.store;
    if (!this.active() || event.button !== 0 || store.view.panning) return false;
    const client = { x: event.clientX, y: event.clientY };
    if (store.view.tool === "pen") {
      event.preventDefault();
      this.penDown(client, event.shiftKey);
      return true;
    }
    return this.editDown(event, client);
  }

  move(event: React.PointerEvent<HTMLElement>): boolean {
    if (!this.active()) return false;
    const client = { x: event.clientX, y: event.clientY };
    const gesture = this.gesture;
    if (!gesture) {
      if (this.store.view.tool === "pen") {
        this.penHover(client, event.shiftKey);
        return true;
      }
      return false;
    }
    if (!gesture.moved && Math.hypot(client.x - gesture.start.x, client.y - gesture.start.y) < DRAG) return true;
    gesture.moved = true;
    if (gesture.kind === "pen") this.penDrag(gesture, client, event.shiftKey);
    else if (gesture.kind === "points") this.dragPoints(gesture, client);
    else this.dragHandle(gesture, client, event.altKey);
    return true;
  }

  up(_event: React.PointerEvent<HTMLElement>): boolean {
    const gesture = this.gesture;
    if (!gesture) return this.active() && this.store.view.tool === "pen";
    this.gesture = null;
    const store = this.store;
    if (gesture.kind === "pen") {
      if (gesture.closing) this.finishPen(true);
      return true;
    }
    const edit = store.view.pathEdit;
    if (edit && gesture.moved) {
      store.edit((doc) => doc.refitPaths(edit.id));
      store.checkpoint();
    }
    return true;
  }

  /** Keys while drawing or editing. Returns true when the key was used. */
  key(event: KeyboardEvent): boolean {
    const store = this.store;
    const view = store.view;
    if (view.pen) {
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        this.finishPen(false);
        return true;
      }
      if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        // Carrying on a path, only the new points come off; the path it started from stays as it was.
        const keep = view.pen.continues?.count ?? 0;
        if (view.pen.anchors.length <= keep) return true;
        const anchors = view.pen.anchors.slice(0, -1);
        store.set({ pen: anchors.length ? { ...view.pen, anchors } : null });
        return true;
      }
      return false;
    }
    if (view.pathEdit) {
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        this.exitEdit();
        return true;
      }
      if ((event.key === "Backspace" || event.key === "Delete") && view.pathEdit.selected.length) {
        event.preventDefault();
        this.deletePoints();
        return true;
      }
      if (event.key.startsWith("Arrow") && view.pathEdit.selected.length) {
        event.preventDefault();
        const step = event.shiftKey ? 8 : 1;
        const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
        const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
        this.nudgePoints(dx, dy);
        return true;
      }
    }
    return false;
  }

  // ---- Pen ----

  private snap(p: Vec): Vec {
    // Path points land on the nearest half pixel, so 1 px strokes stay crisp.
    if (!this.store.view.settings.snapToPixel) return p;
    return { x: Math.round(p.x * 2) / 2, y: Math.round(p.y * 2) / 2 };
  }

  /** Shift keeps the new segment at a multiple of 45 degrees from the last point. */
  private constrain(from: Vec | undefined, to: Vec, on: boolean): Vec {
    if (!on || !from) return to;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const length = Math.hypot(dx, dy);
    return { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length };
  }

  private toScreen(p: Vec): Vec {
    const { camera } = this.store.view;
    return { x: p.x * camera.zoom + camera.x, y: p.y * camera.zoom + camera.y };
  }

  private clientToScreen(client: Vec): Vec {
    const origin = this.store.viewport?.getBoundingClientRect() ?? { left: 0, top: 0 };
    return { x: client.x - origin.left, y: client.y - origin.top };
  }

  /** Client to world, for points read through a path's screen matrix. */
  private clientToWorld(p: Vec): Vec {
    return this.store.toWorld(p.x, p.y);
  }

  private worldToClient(p: Vec): Vec {
    const origin = this.store.viewport?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const screen = this.toScreen(p);
    return { x: screen.x + origin.left, y: screen.y + origin.top };
  }

  /**
   * The end of an open path under the pointer, among the SVGs on the page (selected ones first), with that
   * subpath's anchors turned so the end comes last and mapped to world coordinates. Ends often sit right on an
   * SVG's edge, so candidates are the SVGs whose box, grown by the hit distance, holds the pointer, not only the
   * element the pointer is over.
   */
  private openEndAt(client: Vec): OpenEnd | null {
    const store = this.store;
    const world = store.toWorld(client.x, client.y);
    const margin = CLOSE_HIT / store.view.camera.zoom;
    const ids = new Set(store.view.selection.filter((id) => store.node(id)?.type === "svg"));
    for (const node of store.allNodes()) {
      if (node.type !== "svg" || node.boolean || node.pageId !== store.view.pageId || node.hidden) continue;
      const rect = store.rect(node.id);
      if (
        rect &&
        world.x >= rect.x - margin &&
        world.x <= rect.x + rect.width + margin &&
        world.y >= rect.y - margin &&
        world.y <= rect.y + rect.height + margin
      )
        ids.add(node.id);
    }
    for (const id of ids) {
      if (store.isLocked(id) || store.node(id)?.pageId !== store.view.pageId) continue;
      for (const model of readPathModels(store, id)) {
        for (let sub = 0; sub < model.subpaths.length; sub++) {
          const path = model.subpaths[sub] as SubPath;
          if (path.closed || !path.anchors.length) continue;
          for (const fromStart of [false, true]) {
            const end = (fromStart ? path.anchors[0] : path.anchors[path.anchors.length - 1]) as Anchor;
            const at = apply(model.matrix, end);
            if (Math.hypot(at.x - client.x, at.y - client.y) >= CLOSE_HIT) continue;
            const ordered = fromStart ? P.reverseSubPath(path) : path;
            const toWorld = (p: Vec) => this.clientToWorld(apply(model.matrix, p));
            const anchors = ordered.anchors.map((anchor): Anchor => {
              const out: Anchor = toWorld(anchor);
              if (anchor.in) out.in = toWorld(anchor.in);
              if (anchor.out) out.out = toWorld(anchor.out);
              return out;
            });
            return { id, path: model.index, sub, fromStart, anchors, at: toWorld(end) };
          }
        }
      }
    }
    return null;
  }

  private penDown(client: Vec, shift: boolean) {
    const store = this.store;
    const draft = store.view.pen;
    const world = store.toWorld(client.x, client.y);
    if (!draft) {
      // Pressing on an open path's end carries that path on instead of starting a new one.
      const end = this.openEndAt(client);
      if (end) {
        const anchors = end.anchors;
        store.set({
          pen: {
            container: null,
            anchors,
            hover: null,
            continues: { id: end.id, path: end.path, sub: end.sub, fromStart: end.fromStart, count: anchors.length },
          },
          penEnd: null,
          selection: [end.id],
        });
        this.gesture = {
          kind: "pen",
          start: client,
          anchor: anchors.length - 1,
          closing: false,
          moved: false,
          continuing: true,
        };
        return;
      }
    }
    if (draft && draft.anchors.length >= 2) {
      const first = draft.anchors[0] as Anchor;
      const screen = this.clientToScreen(client);
      const firstScreen = this.toScreen(first);
      if (Math.hypot(screen.x - firstScreen.x, screen.y - firstScreen.y) < CLOSE_HIT) {
        this.gesture = { kind: "pen", start: client, anchor: 0, closing: true, moved: false };
        return;
      }
    }
    const last = draft?.anchors[draft.anchors.length - 1];
    const point = this.snap(this.constrain(last, world, shift));
    if (!draft) {
      const container = frameAt(store, client.x, client.y, new Set());
      store.set({ pen: { container, anchors: [{ x: point.x, y: point.y }], hover: null }, selection: [] });
      this.gesture = { kind: "pen", start: client, anchor: 0, closing: false, moved: false };
      return;
    }
    const anchors = [...draft.anchors, { x: point.x, y: point.y }];
    store.set({ pen: { ...draft, anchors, hover: null } });
    this.gesture = { kind: "pen", start: client, anchor: anchors.length - 1, closing: false, moved: false };
  }

  private penHover(client: Vec, shift: boolean) {
    const draft = this.store.view.pen;
    if (!draft) {
      const end = this.openEndAt(client)?.at ?? null;
      const current = this.store.view.penEnd;
      if (end?.x !== current?.x || end?.y !== current?.y) this.store.set({ penEnd: end });
      return;
    }
    const world = this.store.toWorld(client.x, client.y);
    const last = draft.anchors[draft.anchors.length - 1];
    this.store.set({ pen: { ...draft, hover: this.snap(this.constrain(last, world, shift)) } });
  }

  /** Dragging out a new point pulls its control points, mirrored, like every pen tool. */
  private penDrag(gesture: Extract<Gesture, { kind: "pen" }>, client: Vec, shift: boolean) {
    const store = this.store;
    const draft = store.view.pen;
    if (!draft) return;
    const anchors = draft.anchors.map((anchor) => ({ ...anchor }));
    const anchor = anchors[gesture.anchor];
    if (!anchor) return;
    const world = this.snap(this.constrain(anchor, store.toWorld(client.x, client.y), shift));
    anchor.out = { x: world.x, y: world.y };
    // An end picked up from an existing path keeps its incoming curve; only the new segment bends.
    if (!gesture.continuing) anchor.in = { x: 2 * anchor.x - world.x, y: 2 * anchor.y - world.y };
    // Closing onto the first point: the drag shapes the closing curve, so the incoming side follows the pointer.
    if (gesture.closing) {
      anchor.in = { x: world.x, y: world.y };
      anchor.out = { x: 2 * anchor.x - world.x, y: 2 * anchor.y - world.y };
    }
    store.set({ pen: { ...draft, anchors, hover: null } });
  }

  /** Ends the pen: a path of two or more points becomes an SVG node; a single point is dropped. */
  finishPen(closed: boolean) {
    const store = this.store;
    const draft = store.view.pen;
    this.gesture = null;
    store.set({ pen: null });
    if (draft?.continues) {
      this.finishContinuation(draft, closed);
      return;
    }
    if (!draft || draft.anchors.length < 2) return;
    let origin = { x: 0, y: 0 };
    if (draft.container) {
      const content = contentOrigin(store, draft.container);
      if (content) origin = content;
    }
    const d = P.serializePath(P.translatePaths([{ anchors: draft.anchors, closed }], -origin.x, -origin.y));
    store.checkpoint();
    const id = store.edit((doc) =>
      doc.createPath(
        d,
        { parentId: draft.container, pageId: store.view.pageId },
        { style: { stroke: "#000000", strokeWidth: 1.5 } },
      ),
    );
    store.checkpoint();
    if (!id) return;
    store.set({ tool: "move" });
    store.select([id]);
  }

  /**
   * Writes a carried-on path back into its SVG: the world anchors go through the path element's current screen
   * matrix, inverted, into its own user units (whatever the SVG's viewBox, transforms or the zoom), and the box is
   * refitted so the new points fit.
   */
  private finishContinuation(draft: PenDraft, closed: boolean) {
    const store = this.store;
    const continues = draft.continues;
    if (!continues || (draft.anchors.length <= continues.count && !closed)) return;
    const model = readPathModels(store, continues.id).find((m) => m.index === continues.path);
    const inverse = model ? invert(model.matrix) : null;
    if (!model || !inverse) return;
    const toLocal = (p: Vec) => apply(inverse, this.worldToClient(p));
    const anchors = draft.anchors.map((anchor): Anchor => {
      const out: Anchor = toLocal(anchor);
      if (anchor.in) out.in = toLocal(anchor.in);
      if (anchor.out) out.out = toLocal(anchor.out);
      return out;
    });
    const subpaths = P.continueSubPath(model.subpaths, continues.sub, anchors, continues.fromStart, closed);
    store.checkpoint();
    store.edit((doc) => doc.setPathData(continues.id, continues.path, P.serializePath(subpaths)));
    store.checkpoint();
    store.set({ tool: "move" });
    store.select([continues.id]);
  }

  // ---- Path edit mode ----

  enterEdit(id: string) {
    const store = this.store;
    const node = store.node(id);
    // A boolean group's path is worked out from its children: Enter selects them instead.
    if (!node?.svg || node.boolean || store.view.readOnly || store.isLocked(id)) return false;
    if (!svgPaths(node.svg).length) return false;
    store.select([id]);
    store.set({ pathEdit: { id, selected: [] }, tool: "move", editingText: null });
    return true;
  }

  exitEdit() {
    this.gesture = null;
    this.store.set({ pathEdit: null });
  }

  private hit(models: PathModel[], client: Vec, selected: PointRef[]): Hit | null {
    // Control points first: they sit on top.
    for (const ref of handleAnchors(models, selected)) {
      const anchor = models.find((m) => m.index === ref.path)?.subpaths[ref.sub]?.anchors[ref.anchor];
      const model = models.find((m) => m.index === ref.path);
      if (!anchor || !model) continue;
      for (const side of ["in", "out"] as const) {
        const handle = anchor[side];
        if (!handle) continue;
        const at = apply(model.matrix, handle);
        if (Math.hypot(at.x - client.x, at.y - client.y) < HIT) return { kind: "handle", ref, side };
      }
    }
    for (const model of models) {
      for (let sub = 0; sub < model.subpaths.length; sub++) {
        const anchors = (model.subpaths[sub] as SubPath).anchors;
        for (let anchor = 0; anchor < anchors.length; anchor++) {
          const at = apply(model.matrix, anchors[anchor] as Anchor);
          if (Math.hypot(at.x - client.x, at.y - client.y) < HIT) {
            return { kind: "anchor", ref: { path: model.index, sub, anchor } };
          }
        }
      }
    }
    let best: Extract<Hit, { kind: "segment" }> | null = null;
    let bestDistance = HIT;
    for (const model of models) {
      const onScreen = P.transformPaths(model.subpaths, model.matrix);
      const near = P.nearestOnPath(onScreen, client);
      if (near && near.distance < bestDistance) {
        bestDistance = near.distance;
        best = { kind: "segment", path: model.index, sub: near.path, segment: near.segment, t: near.t };
      }
    }
    return best;
  }

  private editDown(event: React.PointerEvent<HTMLElement>, client: Vec): boolean {
    const store = this.store;
    const edit = store.view.pathEdit;
    if (!edit) return false;
    const models = readPathModels(store, edit.id);
    const hit = this.hit(models, client, edit.selected);
    if (!hit) {
      // A click inside the SVG's box keeps editing, with nothing selected; anywhere else leaves path editing.
      const inside = (event.target as Element | null)?.closest?.("[data-node-id]")?.getAttribute("data-node-id");
      if (inside === edit.id) {
        event.preventDefault();
        store.set({ pathEdit: { ...edit, selected: [] } });
        return true;
      }
      this.exitEdit();
      return false;
    }
    event.preventDefault();
    store.checkpoint();

    if (hit.kind === "handle") {
      this.gesture = {
        kind: "handle",
        start: client,
        models,
        ref: hit.ref,
        side: hit.side,
        mirror: "angle",
        moved: false,
      };
      return true;
    }

    if (hit.kind === "segment") {
      const model = models.find((m) => m.index === hit.path);
      if (!model) return true;
      const subpaths = P.insertAnchor(model.subpaths, hit.sub, hit.segment, hit.t);
      this.write(edit.id, hit.path, subpaths, true);
      const ref = { path: hit.path, sub: hit.sub, anchor: hit.segment + 1 };
      store.set({ pathEdit: { ...edit, selected: [ref] } });
      const next = models.map((m) => (m.index === hit.path ? { ...m, subpaths } : m));
      this.gesture = { kind: "points", start: client, models: next, refs: [ref], moved: false };
      return true;
    }

    const ref = hit.ref;
    const model = models.find((m) => m.index === ref.path);
    const anchor = model?.subpaths[ref.sub]?.anchors[ref.anchor];
    // Double click: corner to smooth and back. Pointer events carry no click count in Chrome, so it is timed here.
    const now = Date.now();
    const double = this.lastPress && sameRef(this.lastPress.ref, ref) && now - this.lastPress.at < 400;
    this.lastPress = double ? null : { ref, at: now };
    if (double && model) {
      this.write(edit.id, ref.path, P.toggleSmooth(model.subpaths, ref.sub, ref.anchor), true);
      store.checkpoint();
      store.set({ pathEdit: { ...edit, selected: [ref] } });
      return true;
    }
    // Alt drag from a point pulls out new control points.
    if (event.altKey && anchor) {
      store.set({ pathEdit: { ...edit, selected: [ref] } });
      this.gesture = { kind: "handle", start: client, models, ref, side: "out", mirror: "full", moved: false };
      return true;
    }
    let selected = edit.selected;
    const already = selected.some((other) => sameRef(other, ref));
    if (event.shiftKey) selected = already ? selected.filter((other) => !sameRef(other, ref)) : [...selected, ref];
    else if (!already) selected = [ref];
    store.set({ pathEdit: { ...edit, selected } });
    this.gesture = { kind: "points", start: client, models, refs: selected, moved: false };
    return true;
  }

  private write(id: string, index: number, subpaths: SubPath[], refit: boolean) {
    this.store.edit((doc) => doc.setPathData(id, index, P.serializePath(subpaths), { refit }));
  }

  private dragPoints(gesture: Extract<Gesture, { kind: "points" }>, client: Vec) {
    const edit = this.store.view.pathEdit;
    if (!edit) return;
    const delta = { x: client.x - gesture.start.x, y: client.y - gesture.start.y };
    for (const model of gesture.models) {
      const refs = gesture.refs.filter((ref) => ref.path === model.index);
      if (!refs.length) continue;
      const inverse = invert(model.matrix);
      if (!inverse) continue;
      const local = applyVector(inverse, delta);
      let subpaths = model.subpaths;
      for (const ref of refs) {
        const anchor = model.subpaths[ref.sub]?.anchors[ref.anchor];
        if (!anchor) continue;
        subpaths = P.moveAnchor(subpaths, ref.sub, ref.anchor, { x: anchor.x + local.x, y: anchor.y + local.y });
      }
      this.write(edit.id, model.index, subpaths, false);
    }
  }

  private dragHandle(gesture: Extract<Gesture, { kind: "handle" }>, client: Vec, alt: boolean) {
    const edit = this.store.view.pathEdit;
    const model = gesture.models.find((m) => m.index === gesture.ref.path);
    const inverse = model ? invert(model.matrix) : null;
    if (!edit || !model || !inverse) return;
    const anchor = model.subpaths[gesture.ref.sub]?.anchors[gesture.ref.anchor];
    if (!anchor) return;
    const to = apply(inverse, client);
    // A smooth point stays smooth unless Alt breaks it; a corner's control points move on their own.
    const mirror = gesture.mirror === "full" ? "full" : alt || !P.isSmooth(anchor) ? "none" : "angle";
    const subpaths = P.moveHandle(model.subpaths, gesture.ref.sub, gesture.ref.anchor, gesture.side, to, mirror);
    this.write(edit.id, model.index, subpaths, false);
  }

  private deletePoints() {
    const store = this.store;
    const edit = store.view.pathEdit;
    if (!edit) return;
    const node = store.node(edit.id);
    if (!node?.svg) return;
    const all = svgPaths(node.svg);
    store.checkpoint();
    store.edit((doc) => {
      const remaining = all.map((path, index) => {
        const refs = edit.selected.filter((ref) => ref.path === index);
        const subpaths = P.parsePath(path.d);
        return refs.length
          ? P.removeAnchors(
              subpaths,
              refs.map((ref) => ({ path: ref.sub, anchor: ref.anchor })),
            )
          : subpaths;
      });
      if (remaining.every((subpaths) => subpaths.length === 0)) {
        doc.deleteNodes([edit.id]);
        return;
      }
      remaining.forEach((subpaths, index) => {
        doc.setPathData(edit.id, index, P.serializePath(subpaths), { refit: false });
      });
      doc.refitPaths(edit.id);
    });
    store.checkpoint();
    if (store.node(edit.id)) store.set({ pathEdit: { ...edit, selected: [] } });
    else store.set({ pathEdit: null, selection: [] });
  }

  private nudgePoints(dx: number, dy: number) {
    const store = this.store;
    const edit = store.view.pathEdit;
    if (!edit) return;
    const zoom = store.view.camera.zoom;
    const models = readPathModels(store, edit.id);
    // Nudges are in canvas pixels: a screen vector of dx times the zoom.
    const delta = { x: dx * zoom, y: dy * zoom };
    store.edit((doc) => {
      for (const model of models) {
        const refs = edit.selected.filter((ref) => ref.path === model.index);
        const inverse = invert(model.matrix);
        if (!refs.length || !inverse) continue;
        const local = applyVector(inverse, delta);
        let subpaths = model.subpaths;
        for (const ref of refs) {
          const anchor = subpaths[ref.sub]?.anchors[ref.anchor];
          if (anchor)
            subpaths = P.moveAnchor(subpaths, ref.sub, ref.anchor, { x: anchor.x + local.x, y: anchor.y + local.y });
        }
        doc.setPathData(edit.id, model.index, P.serializePath(subpaths), { refit: false });
      }
      doc.refitPaths(edit.id);
    });
  }
}

export { apply as applyMatrix };
