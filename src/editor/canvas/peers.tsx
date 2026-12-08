import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PresenceState } from "~/lib/sync/presence-wire";
import { type Peer, usePresence, usePresenceValue } from "../presence";
import { type Rect, useEditor, useView } from "../store";
import { type Point, projected, projectedQuad } from "./geometry";
import {
  EDGE,
  layoutWorkingTags,
  TAG_HEIGHT,
  type WorkingFrame,
  type WorkingTag as WorkingTagLayout,
} from "./working-tags";

// Everyone else on the canvas, in screen space like the rest of the overlay: their selections outlined in their
// colour, agents' working frames with "is working" tags (one per agent per cluster of frames, working-tags.ts), and
// live cursors with name labels. Also reports this person's pointer to the others.

/** points: a layer drawn in 3D, outlined through its projected corners (geometry.ts). */
type Outline = { key: string; rect: Rect; color: string; points?: Point[] };

const EMPTY_PEERS: Peer[] = [];

export function PeersLayer() {
  const store = useEditor();
  const presence = usePresence();
  const peers = usePresenceValue((value) => value.peers, EMPTY_PEERS);
  const camera = useView((view) => view.camera);
  const pageId = useView((view) => view.pageId);
  const tick = useView((view) => view.layoutTick);
  const showCursors = useView((view) => view.settings.cursors);
  const ref = useRef<HTMLDivElement | null>(null);
  const [outlines, setOutlines] = useState<Outline[]>([]);
  /** The frames agents are working on, in world coordinates, for their tags. */
  const [working, setWorking] = useState<WorkingFrame[]>([]);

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
    for (const peer of peers) {
      const { state } = peer;
      // Agents work across pages: the page their presence names is the one they touched last (in a paged file), and
      // their nodes only measure on the page that shows them, so an agent's outlines are looked for on every page.
      if (state.user.kind !== "agent" && state.page !== undefined && state.page !== pageId) continue;
      const color = state.user.color;
      const working = new Set(state.working?.nodeIds ?? []);
      const points = (id: string) => (projected(store, id) ? projectedQuad(store, id)?.points : undefined);
      for (const id of working) {
        const rect = store.rect(id);
        if (!rect) continue;
        next.push({ key: `${peer.clientId}w${id}`, rect, color, points: points(id) });
        frames.push({ clientId: peer.clientId, rect });
      }
      for (const id of state.selection ?? []) {
        if (working.has(id)) continue;
        const rect = store.rect(id);
        if (rect) next.push({ key: `${peer.clientId}s${id}`, rect, color, points: points(id) });
      }
    }
    setOutlines((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
    setWorking((previous) => (JSON.stringify(previous) === JSON.stringify(frames) ? previous : frames));
  }, [peers, pageId, tick, store]);

  const toScreen = (rect: Rect): Rect => ({
    x: rect.x * camera.zoom + camera.x,
    y: rect.y * camera.zoom + camera.y,
    width: rect.width * camera.zoom,
    height: rect.height * camera.zoom,
  });

  const tags = layoutWorkingTags(
    working.map((frame) => ({ clientId: frame.clientId, rect: toScreen(frame.rect) })),
    peers,
  );

  // A previewed version isn't where anyone else is.
  if (presence && presence.store !== store) return <div ref={ref} hidden />;

  return (
    <div ref={ref} className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
      {outlines.map((outline) => {
        const rect = toScreen(outline.rect);
        return (
          <div
            key={outline.key}
            className="absolute"
            style={{
              left: rect.x - 0.75,
              top: rect.y - 0.75,
              width: rect.width + 1.5,
              height: rect.height + 1.5,
              boxShadow: outline.points ? undefined : `inset 0 0 0 1.5px ${outline.color}`,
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
                  strokeWidth={1.5}
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </div>
        );
      })}
      {tags.map((tag) => (
        <WorkingTag key={tag.key} tag={tag} />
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
 * Board 5KS-0: a tag on the top right of the frames an agent is working on. Its right edge sits on the frames' and
 * its size is fixed in screen pixels, so it reads the same at any zoom. Pinned: frames running off the left of the
 * canvas, so the tag starts at the canvas's edge instead.
 */
function WorkingTag({ tag }: { tag: WorkingTagLayout }) {
  const { label, color, top } = tag;
  return (
    <div
      className={`absolute flex items-center gap-[5px] rounded-[5px] px-[7px] py-[3px] whitespace-nowrap ${tag.pinned ? "" : "-translate-x-full"}`}
      style={{ background: color, left: tag.pinned ? EDGE : tag.right + 0.75, top, height: TAG_HEIGHT }}
      data-working-tag={label}
    >
      <span className="size-1.5 shrink-0 animate-spin rounded-full border-[1.5px] border-white/90 border-t-transparent" />
      <span className="text-[11px] leading-[14px] font-semibold text-white">{label}</span>
    </div>
  );
}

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
