import { type NodeData, type VideoFill, videoLayerStyle } from "@straye/doc";
import { type CSSProperties, createContext, useContext, useEffect, useRef } from "react";
import { motionClock } from "../motion/clock";

// A node's video fill on the canvas: a <video> at the back of the node (z-index -1 in its isolated stacking
// context, like a shader layer), playing from the fill's start time at its speed, looping back to the start. Clips
// only play while some of them is on screen, so a page of heroes doesn't decode them all at once, and the canvas
// keeps them muted: sound is for the site, not for designing it. Present mode is the site, so there a clip plays
// with sound unless its fill is muted.

/** True inside the prototype player, where clips keep the sound their fill asks for. */
export const VideoSound = createContext(false);

export function VideoLayer({ node }: { node: NodeData }) {
  const fill = node.video;
  const ref = useRef<HTMLVideoElement | null>(null);
  const visible = useRef(false);
  const muted = !useContext(VideoSound) || !!fill?.muted;

  // Speed, start and looping, and play or pause with visibility.
  useEffect(() => {
    const video = ref.current;
    if (!video || !fill) return;
    const atStart = () => {
      if (video.readyState >= 1 && Math.abs(video.currentTime - fill.start) > 0.05) video.currentTime = fill.start;
    };
    // A browser that won't start sound without a gesture still plays the clip, muted.
    const play = () =>
      video.play().catch(() => {
        if (video.muted) return;
        video.muted = true;
        void video.play().catch(() => {});
      });
    const sync = () => {
      video.playbackRate = fill.speed;
      video.defaultPlaybackRate = fill.speed;
      // Motion paused (the zoom menu's Play motion, reduced motion, a hidden tab) holds the clip's frame too.
      if (fill.autoplay && visible.current && motionClock.playing) void play();
      else video.pause();
    };
    const onMetadata = () => {
      atStart();
      sync();
    };
    // The native loop restarts at 0; a fill that starts later loops back to its own start.
    const onTime = () => {
      if (fill.loop && fill.start > 0 && video.currentTime < fill.start - 0.25) atStart();
    };
    const onEnded = () => {
      if (!fill.loop) return;
      atStart();
      void play();
    };
    video.addEventListener("loadedmetadata", onMetadata);
    video.addEventListener("timeupdate", onTime);
    video.addEventListener("ended", onEnded);
    if (video.readyState >= 1) onMetadata();
    const unwatch = motionClock.watch(video, (on) => {
      visible.current = on;
      sync();
    });
    const unsubscribe = motionClock.subscribe(sync);
    return () => {
      unwatch();
      unsubscribe();
      video.removeEventListener("loadedmetadata", onMetadata);
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("ended", onEnded);
    };
  }, [fill]);

  if (!fill) return null;
  return (
    <video
      ref={ref}
      data-video-layer=""
      data-fit={fill.fit}
      {...(fill.frame !== undefined ? { "data-frame": String(fill.frame) } : {})}
      aria-hidden
      src={fill.src}
      poster={fill.poster}
      muted={muted}
      playsInline
      loop={fill.loop && fill.start === 0}
      preload="auto"
      crossOrigin="anonymous"
      style={videoLayerStyle(fill) as CSSProperties}
    />
  );
}

/** The fill a canvas video layer draws, read back from its node (exports find layers in the DOM). */
export function layerFill(layer: Element, node: (id: string) => NodeData | undefined): VideoFill | undefined {
  const id = layer.parentElement?.getAttribute("data-node-id");
  return id ? node(id)?.video : undefined;
}
