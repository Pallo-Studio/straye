import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PresenceState } from "~/lib/sync/presence-wire";
import { WorkingRobot } from "../panels/page-working-indicator";
import { type Peer, usePresence, usePresenceValue } from "../presence";
import { type Rect, useEditor, useView } from "../store";
import { type Point, projected, projectedQuad } from "./geometry";
import { outlineHidden, workingRoots } from "./working-outlines";
import {
  EDGE,
  layoutWorkingTags,
  TAG_HEIGHT,
  titleBox,
  type WorkingFrame,
  type WorkingTag as WorkingTagLayout,
} from "./working-tags";

// Everyone else on the canvas, in screen space like the rest of the overlay: their selections outlined in their
// colour, agents' working frames with a faint outline and an "is working" tag (one per cluster of frames,
// working-tags.ts; one outline per top-level frame, working-outlines.ts), and live cursors with name labels. Also
// reports this person's pointer to the others.

/**
 * points: a layer drawn in 3D, outlined through its projected corners (geometry.ts). working: the top-level frame an
 * agent is working in, whose id `working` is, drawn faintly and hidden while this person looks at it.
 */
type Outline = { key: string; rect: Rect; color: string; points?: Point[]; working?: string };

const EMPTY_PEERS: Peer[] = [];

export function PeersLayer() {
  const store = useEditor();
  const presence = usePresence();
  const peers = usePresenceValue((value) => value.peers, EMPTY_PEERS);
  // Outlines come from selections and work, which stay the same while others' pointers move (presence.ts work).
  const work = usePresenceValue((value) => value.work, EMPTY_PEERS);
  const camera = useView((view) => view.camera);
  const pageId = useView((view) => view.pageId);
  const tick = useView((view) => view.layoutTick);
  const showCursors = useView((view) => view.settings.cursors);
  const selection = useView((view) => view.selection);
  const hover = useView((view) => view.hover);
  const ref = useRef<HTMLDivElement | null>(null);
  const [outlines, setOutlines] = useState<Outline[]>([]);
  /** The frames agents are working on, in world coordinates, for their tags. */
  const [working, setWorking] = useState<WorkingFrame[]>([]);
  /** Top-level frames and their names, whose titles (overlay.tsx) the tags keep clear of. */
  const [titled, setTitled] = useState<{ rect: Rect; name: string }[]>([]);

  // This person's pointer, in world coordinates, for everyone else.
  useEffect(() => {
    const canvas = ref.current?.parentElement;
    if (!canvas || !presence) return;
    const move = (event: PointerEvent) => presence.setCursor(store.toWorld(event.clientX, event.clientY));
    const leave = () => presence.setCursor(null);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerleave", leave);
    return () => {
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerleave", leave);
    };
  }, [store, presence]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measures when the layout or camera moves.
  useLayoutEffect(() => {
    const next: Outline[] = [];
    const frames: WorkingFrame[] = [];
    const outlined = new Set<string>();
    for (const peer of work) {
      const { state } = peer;
      // Agents work across pages: the page their presence names is the one they touched last (in a paged file), and
      // their nodes only measure on the page that shows them, so an agent's outlines are looked for on every page.
      if (state.user.kind !== "agent" && state.page !== undefined && state.page !== pageId) continue;
      const color = state.user.color;
      const working = new Set(state.working?.nodeIds ?? []);
      const points = (id: string) => (projected(store, id) ? projectedQuad(store, id)?.points : undefined);
      // Nested parts show only through the tag: the outline goes on the frame they sit in, once for every agent.
      for (const id of workingRoots(working, (node) => store.layout.rootOf(node))) {
        const rect = store.rect(id);
        if (!rect) continue;
        frames.push({ clientId: peer.clientId, rect });
        if (outlined.has(id)) continue;
        outlined.add(id);
        next.push({ key: `w${id}`, rect, color, points: points(id), working: id });
      }
      for (const id of state.selection ?? []) {
        if (working.has(id)) continue;
        const rect = store.rect(id);
        if (rect) next.push({ key: `${peer.clientId}s${id}`, rect, color, points: points(id) });
      }
    }
    setOutlines((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
    setWorking((previous) => (JSON.stringify(previous) === JSON.stringify(frames) ? previous : frames));
    // As overlay.tsx labels them: visible frames at the top of the page. Only read while there are tags to place.
    const titles = frames.length
      ? store.childIds(null).flatMap((id) => {
          const node = store.node(id);
          const rect = node?.type === "frame" && !node.hidden ? store.rect(id) : null;
          return node && rect ? [{ rect, name: node.name }] : [];
        })
      : [];
    setTitled((previous) => (JSON.stringify(previous) === JSON.stringify(titles) ? previous : titles));
  }, [work, pageId, tick, store]);

  const toScreen = (rect: Rect): Rect => ({
    x: rect.x * camera.zoom + camera.x,
    y: rect.y * camera.zoom + camera.y,
    width: rect.width * camera.zoom,
    height: rect.height * camera.zoom,
  });

  const tags = layoutWorkingTags(
    working.map((frame) => ({ clientId: frame.clientId, rect: toScreen(frame.rect) })),
    work,
    titled.map((frame) => titleBox(toScreen(frame.rect), frame.name)),
  );

  // Frames this person is looking at (selected or hovered, or something in them), which working outlines leave clear.
  const engaged = new Set([...selection, ...(hover ? [hover] : [])].map((id) => store.layout.rootOf(id)));

  // A previewed version isn't where anyone else is.
  if (presence && presence.store !== store) return <div ref={ref} hidden />;

  return (
    <div ref={ref} className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
      {outlines.map((outline) => {
        const rect = toScreen(outline.rect);
        const working = outline.working !== undefined;
        const hidden = working && outlineHidden(outline.working as string, rect, store.viewportSize, engaged);
        const stroke = working ? 1 : 1.5;
        return (
          <div
            key={outline.key}
            className={
              working
                ? "working-outline absolute transition-opacity duration-300 ease-out motion-reduce:transition-none"
                : "absolute"
            }
            data-working-outline={outline.working}
            style={{
              opacity: working ? (hidden ? 0 : 0.35) : undefined,
              left: rect.x - 0.75,
              top: rect.y - 0.75,
              width: rect.width + 1.5,
              height: rect.height + 1.5,
              boxShadow: outline.points ? undefined : `inset 0 0 0 ${stroke}px ${outline.color}`,
            }}
          >
            {outline.points && (
              <svg className="absolute inset-0 overflow-visible" width="100%" height="100%" aria-hidden>
                <polygon
                  points={outline.points
                    .map(
                      (p) =>
                        `${p.x * camera.zoom + camera.x - rect.x + 0.75},${p.y * camera.zoom + camera.y - rect.y + 0.75}`,
                    )
                    .join(" ")}
                  fill="none"
                  stroke={outline.color}
                  strokeWidth={stroke}
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </div>
        );
      })}
      {tags.map((tag) => (
        <WorkingTag
          key={tag.key}
          label={tag.label}
          color={tag.color}
          right={tag.right}
          top={tag.top}
          pinned={tag.pinned}
        />
      ))}
      {showCursors &&
        peers.map((peer) =>
          peer.state.page === pageId && peer.state.cursor ? (
            <Cursor
              key={peer.clientId}
              state={peer.state}
              x={peer.state.cursor.x * camera.zoom + camera.x}
              y={peer.state.cursor.y * camera.zoom + camera.y}
            />
          ) : null,
        )}
    </div>
  );
}

/**
 * Board 5KS-0: a tag on the top right of the frames agents are working on, with the working robot. Its right edge
 * sits on the frames' and its size is fixed in screen pixels, so it reads the same at any zoom. Pinned: frames running off the left of the
 * canvas, so the tag starts at the canvas's edge instead. Primitive props, so it draws again only when it changes.
 */
const WorkingTag = memo(function WorkingTag({
  label,
  color,
  right,
  top,
  pinned,
}: Pick<WorkingTagLayout, "label" | "color" | "right" | "top" | "pinned">) {
  return (
    <div
      className={`absolute flex items-center gap-[5px] rounded-[5px] px-[7px] py-[3px] whitespace-nowrap shadow-[0_1px_2px_rgb(0_0_0/0.18)] ${pinned ? "" : "-translate-x-full"}`}
      style={{ background: color, left: pinned ? EDGE : right + 0.75, top, height: TAG_HEIGHT }}
      data-working-tag={label}
    >
      <span className="flex shrink-0 text-white">
        <WorkingRobot size={13} stroke={2.2} />
      </span>
      <span className="text-[11px] leading-[14px] font-semibold text-white">{label}</span>
    </div>
  );
});

/** Board 5KY-0: an arrow in the person's colour and their name on a matching tag. */
function Cursor({ state, x, y }: { state: PresenceState; x: number; y: number }) {
  const color = state.user.color;
  return (
    <div
      className="absolute top-0 left-0 flex flex-col gap-0.5 transition-transform duration-75 ease-linear will-change-transform"
      style={{ transform: `translate(${x - 1.75}px, ${y - 1.2}px)` }}
      data-peer-cursor={state.user.name}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" className="shrink-0" aria-hidden>
        <path d="M3 2l18 8-8 2.5L10 21z" fill={color} stroke="#FFFFFF" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
      <div className="w-max translate-x-[10px] rounded-[5px] px-[7px] py-[2px]" style={{ background: color }}>
        <span className="text-[11px] leading-[14px] font-semibold whitespace-nowrap text-white">
          {state.user.name}
          {state.user.guest && <span className="ml-1 font-normal opacity-80">Guest</span>}
        </span>
      </div>
    </div>
  );
}
