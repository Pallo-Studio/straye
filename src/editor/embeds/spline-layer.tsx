import { embedLayerStyle, embedPosterTime, type NodeData, type SplineEmbed } from "@straye/doc";
import {
  type CSSProperties,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useView } from "../store";
import { EmbedPointers } from "./rive-layer";
import { type SplineLayerState, splinePlayer } from "./spline-player";

// A node's Spline embed on the canvas (@straye/doc embed.ts): a <div data-embed-layer> at the back of the node
// (z-index -1 in its isolated stacking context, like a video fill). The shared player (spline-player.ts) puts the
// live scene's canvas in its host and decides whether it plays; a scene past the live-scene cap shows its poster and
// a click-to-play button instead. On the canvas the scene takes no pointer, so clicks select the layer; in present
// mode it does, so the scene's own hover and click events work as on the site.

const IDLE: SplineLayerState = { capped: false, poster: null, loading: false, error: null };
const noop = () => () => {};

export function SplineLayer({ node }: { node: NodeData }) {
  const embed = node.embed?.kind === "spline" ? (node.embed as SplineEmbed) : null;
  const box = useRef<HTMLDivElement | null>(null);
  const host = useRef<HTMLDivElement | null>(null);
  const [handle, setHandle] = useState<ReturnType<typeof splinePlayer.mount> | null>(null);
  const interactive = useContext(EmbedPointers);

  useEffect(() => {
    if (!box.current || !host.current) return;
    // In the prototype player (where embeds take the pointer), in front of the canvas for a place to play.
    const made = splinePlayer.mount(box.current, host.current, node.id, interactive);
    setHandle(made);
    return () => {
      made.dispose();
      setHandle(null);
    };
  }, [node.id, interactive]);

  useEffect(() => {
    handle?.update(embed);
  }, [handle, embed]);

  const state = useSyncExternalStore(
    handle?.subscribe ?? noop,
    () => handle?.state() ?? IDLE,
    () => IDLE,
  );

  if (!embed) return null;
  const style = embedLayerStyle() as CSSProperties;
  if (interactive) style.pointerEvents = "auto";
  return (
    <div
      ref={box}
      data-embed-layer=""
      data-embed-kind="spline"
      data-spline={JSON.stringify(embed)}
      data-poster-time={String(embedPosterTime(embed))}
      data-embed-state={state.capped ? "capped" : state.loading ? "loading" : state.error ? "error" : "live"}
      aria-hidden
      style={style}
    >
      <div
        ref={host}
        data-spline-host=""
        style={{ position: "absolute", inset: 0, borderRadius: "inherit", overflow: "hidden" }}
      />
      {state.capped && state.poster && (
        <img
          data-embed-chrome=""
          alt=""
          src={state.poster}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", borderRadius: "inherit" }}
        />
      )}
      {state.capped && <PlayButton onPlay={() => handle?.play()} />}
      {state.error && !state.capped && <PlayButton>This scene didn't load</PlayButton>}
    </div>
  );
}

/**
 * The Play button's look, inline: it shows only past the live-scene cap, and utility classes of its own would add to
 * the stylesheet every page loads.
 */
const PLAY_STYLE: CSSProperties = {
  position: "absolute",
  top: "50%",
  left: "50%",
  display: "flex",
  alignItems: "center",
  gap: 6,
  height: 32,
  padding: "0 12px",
  borderRadius: 9999,
  border: "none",
  background: "rgb(0 0 0 / 0.72)",
  color: "#fff",
  fontSize: 12,
  lineHeight: "16px",
  whiteSpace: "nowrap",
  cursor: "pointer",
  pointerEvents: "auto",
};

/** The Play button's size on screen at scale 1, about. */
const BUTTON = { width: 72, height: 32 };
/** The didn't-load line's, about. */
const NOTE = { width: 150, height: 32 };

/**
 * Click to play, for a scene past the live-scene cap; without `onPlay`, a line saying the scene didn't load (the
 * Embed section says why and what to do). It sits in the layer, so the canvas zoom would shrink it with the scene: it
 * scales back by the zoom to stay the same size on screen. Mounted only while a scene waits or failed, so only those
 * follow the zoom.
 */
function PlayButton({ onPlay, children }: { onPlay?: () => void; children?: string }) {
  const zoom = useView((view) => view.camera.zoom);
  const ref = useRef<HTMLElement | null>(null);
  // The layer's own size, in its coordinates: the button never grows past it, however far out the canvas zooms.
  const [room, setRoom] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const layer = ref.current?.parentElement;
    if (layer) setRoom({ width: layer.clientWidth, height: layer.clientHeight });
  }, []);
  const size = onPlay ? BUTTON : NOTE;
  const fit = room ? Math.min((room.width * 0.8) / size.width, (room.height * 0.8) / size.height) : Infinity;
  const scale = Math.min(1 / Math.max(0.01, zoom), fit);
  const style = { ...PLAY_STYLE, transform: `translate(-50%, -50%) scale(${scale})` };
  if (!onPlay)
    return (
      <span ref={ref} data-embed-chrome="" style={{ ...style, cursor: "default", pointerEvents: "none" }}>
        {children}
      </span>
    );
  return (
    <button
      ref={(element) => {
        ref.current = element;
      }}
      type="button"
      data-embed-chrome=""
      data-spline-play=""
      title="Four 3D scenes are playing already. Click to play this one instead."
      style={style}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onPlay();
      }}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <path d="M2 1l7 4-7 4z" fill="currentColor" />
      </svg>
      Play
    </button>
  );
}
