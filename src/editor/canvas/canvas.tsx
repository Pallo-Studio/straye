import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { MARKS, markPaintOnce } from "~/lib/perf";
import { CommentsLayer } from "../comments/layer";
import { useMotionPlaying } from "../motion/clock";
import { openCanvasMenu } from "../panels/layer-menu";
import { useEditor, useTokens, useView } from "../store";
import { CAMERA_SETTLE_MS } from "./board-plan";
import { WidthPreview } from "./breakpoint-preview";
import { holdHistorySwipe } from "./history-swipe";
import { type Handle, type Interactions, nodeAtPoint } from "./interactions";
import { LinkPopover } from "./link-popover";
import { PageNodes } from "./node-view";
import { Overlay } from "./overlay";
import { PeersLayer } from "./peers";

// The canvas: a plain grey viewport, the world layer (real DOM nodes under one CSS transform) and the overlay on
// top. The pixel grid appears from 600% zoom.

const PIXEL_GRID_FROM = 6;

function PixelGrid() {
  // Null below the zoom the grid shows from, so panning there renders nothing.
  const camera = useView((view) =>
    view.settings.pixelGrid && view.camera.zoom >= PIXEL_GRID_FROM ? view.camera : null,
  );
  if (!camera) return null;
  return (
    <div
      className="pointer-events-none absolute inset-0"
      style={{
        backgroundImage:
          "linear-gradient(to right, rgb(128 128 128 / 0.18) 1px, transparent 1px), linear-gradient(to bottom, rgb(128 128 128 / 0.18) 1px, transparent 1px)",
        backgroundSize: `${camera.zoom}px ${camera.zoom}px`,
        backgroundPosition: `${camera.x}px ${camera.y}px`,
      }}
    />
  );
}

export function Canvas({ interactions }: { interactions: Interactions }) {
  const store = useEditor();
  const ref = useRef<HTMLDivElement | null>(null);
  const world = useRef<HTMLDivElement | null>(null);
  const pageId = useView((view) => view.pageId);
  const tool = useView((view) => view.tool);
  const panning = useView((view) => view.panning);
  const preview = useView((view) => view.preview);
  const playing = useMotionPlaying();
  const background = useView(() => store.pages().find((page) => page.id === store.view.pageId)?.background ?? "");
  const tokens = useTokens();

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    store.viewport = element;
    // Not passive: every wheel here pans or zooms and is default-prevented, so a sideways trackpad swipe on the canvas
    // never reaches the browser's history swipe. The page's overscroll is held too, for swipes beside the canvas.
    const onWheel = (event: WheelEvent) => interactions.wheel(event);
    element.addEventListener("wheel", onWheel, { passive: false });
    const releaseHistorySwipe = holdHistorySwipe();
    // Web fonts finishing their load change text sizes without a doc change.
    const onFonts = () => store.set((view) => ({ layoutTick: view.layoutTick + 1 }));
    document.fonts?.addEventListener?.("loadingdone", onFonts);
    // The viewport's size decides which artboards are mounted (board-plan.ts); read here, never per frame.
    const measureViewport = () => {
      // The panels around the canvas only move it by resizing it (or the window), so its corner is read again then.
      store.viewportMoved();
      const { width, height } = store.viewportSize;
      if (width === element.clientWidth && height === element.clientHeight) return;
      store.viewportSize = { width: element.clientWidth, height: element.clientHeight };
      store.mountsChanged();
    };
    measureViewport();
    const resize = new ResizeObserver(() => {
      measureViewport();
      onFonts();
    });
    resize.observe(element);
    // So do images loading inside layers that hug their content; a page of them bumps the layout once a frame.
    let imageFrame = 0;
    const onImage = (event: Event) => {
      // An artboard's own picture (low zoom) is drawn at its box: loading it moves nothing.
      if (!(event.target instanceof HTMLImageElement) || event.target.dataset.boardPicture || imageFrame) return;
      imageFrame = requestAnimationFrame(() => {
        imageFrame = 0;
        onFonts();
      });
    };
    element.addEventListener("load", onImage, true);
    // A settings toggle saves a moment later; a reload in that moment still keeps it.
    const onHide = () => store.flushSettings();
    window.addEventListener("pagehide", onHide);
    const onWindow = () => store.viewportMoved();
    window.addEventListener("resize", onWindow);
    window.addEventListener("scroll", onWindow, true);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("resize", onWindow);
      window.removeEventListener("scroll", onWindow, true);
      store.viewportMoved();
      store.flushSettings();
      cancelAnimationFrame(imageFrame);
      element.removeEventListener("load", onImage, true);
      element.removeEventListener("wheel", onWheel);
      releaseHistorySwipe();
      document.fonts?.removeEventListener?.("loadingdone", onFonts);
      resize.disconnect();
      interactions.stopFrames();
      if (store.viewport === element) store.viewport = null;
    };
  }, [store, interactions]);

  // The camera goes straight to the world's transform: panning and zooming don't render the canvas again.
  useLayoutEffect(() => {
    const place = () => {
      const { x, y, zoom } = store.view.camera;
      if (world.current) world.current.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
    };
    place();
    return store.subscribeField("camera", place);
  }, [store]);

  // While the camera moves, the world gets a layer of its own, so a pan or zoom only moves pixels the GPU already
  // has instead of painting every layer of the file again each frame. Once it settles the layer goes, and the
  // browser draws the world again at the new zoom, sharp.
  useEffect(() => {
    let settle: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = store.subscribeField("camera", () => {
      const element = world.current;
      if (!element) return;
      element.style.willChange = "transform";
      if (settle) clearTimeout(settle);
      settle = setTimeout(() => {
        settle = null;
        element.style.willChange = "";
      }, CAMERA_SETTLE_MS);
    });
    return () => {
      unsubscribe();
      if (settle) clearTimeout(settle);
    };
  }, [store]);

  // The first frame that paints a layer of the open page, live or in its artboard's picture (a page opened zoomed out
  // may mount none at all), for lib/perf.ts MARKS.canvasFirstPaint: what the perf suite
  // times a file's opening by.
  useLayoutEffect(() => {
    const element = world.current;
    if (!element) return;
    const painted = () => {
      if (!element.querySelector("[data-node-id], [data-board-picture]")) return false;
      markPaintOnce(MARKS.canvasFirstPaint);
      return true;
    };
    if (painted()) return;
    const observer = new MutationObserver(() => {
      if (painted()) observer.disconnect();
    });
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  // Tokens are CSS variables on the world, with the light or dark value the preview asks for.
  const worldStyle = useMemo(() => {
    const style: Record<string, string> = {
      transformOrigin: "0 0",
      fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
      fontSize: "16px",
      lineHeight: "normal",
      letterSpacing: "normal",
      color: "#000000",
    };
    for (const token of tokens) style[`--${token.name}`] = preview === "dark" ? token.dark : token.light;
    return style as CSSProperties;
  }, [tokens, preview]);

  const cursor =
    panning || tool === "hand"
      ? "grab"
      : tool === "text"
        ? "text"
        : tool === "move"
          ? "default"
          : tool === "zoom"
            ? "zoom-in"
            : "crosshair";

  return (
    <div
      ref={ref}
      data-canvas
      role="application"
      aria-label="Canvas"
      className="relative min-w-0 flex-1 touch-none overflow-hidden overscroll-none bg-canvas outline-none select-none data-[grabbing]:!cursor-grabbing"
      style={{ cursor, background: background || undefined }}
      onPointerDown={(event) => interactions.down(event)}
      onPointerMove={(event) => interactions.queueMove(event)}
      onPointerUp={(event) => interactions.up(event)}
      onPointerCancel={() => interactions.cancel()}
      onPointerLeave={() => {
        if (interactions.gesture) return;
        interactions.dropMove();
        store.set({ hover: null });
      }}
      onDoubleClick={(event) => onDoubleClick(event)}
      onContextMenu={(event) => {
        event.preventDefault();
        // Right-click pans instead when that setting is on; otherwise it opens the layer menu.
        if (store.view.settings.rightClickPan || interactions.gesture || store.view.pen) return;
        openCanvasMenu(store, event, interactions.pick(event.target as Element, false).target);
      }}
    >
      <div
        ref={world}
        className="absolute top-0 left-0 isolate"
        style={worldStyle}
        data-world
        data-theme-preview={preview}
        // Motion paused (the zoom menu's Play motion, reduced motion, a hidden tab): every animation holds its frame.
        data-motion-paused={playing ? undefined : ""}
      >
        {pageId && <PageNodes pageId={pageId} />}
        <WidthPreview />
      </div>
      <PixelGrid />
      <PeersLayer />
      <Overlay interactions={interactions} />
      <LinkPopover />
      <CommentsLayer />
    </div>
  );

  function onDoubleClick(event: React.MouseEvent<HTMLDivElement>) {
    if (store.view.tool !== "move" || store.view.pathEdit) return;
    // Everything is worked out from where the pointer is, not from the event's target: every press captures the
    // pointer on the canvas (interactions.ts capture), so a real double click arrives aimed at the canvas itself
    // and its target says nothing about what was under the pointer. Only presses on the layers or the selection's
    // overlay count; a comment pin or a popover on top keeps its own double click.
    const { clientX: x, clientY: y } = event;
    const top = document.elementFromPoint(x, y);
    if (!top?.closest("[data-world], [data-overlay]")) return;
    // On a resize handle: text under it is edited (on a small layer the handles cover its words), anything else
    // fits that side to its content.
    const handle = top.closest<HTMLElement>("[data-handle]")?.dataset.handle as Handle | undefined;
    const deepest = nodeAtPoint(x, y);
    if (handle) {
      if (!deepest || !store.editText(deepest, { x, y, word: true })) interactions.fitFromHandle(handle, event.altKey);
      return;
    }
    if (!deepest) return;
    const [current] = store.view.selection;
    const node = store.node(current);
    // Double click on a selected SVG edits its paths.
    if (node?.type === "svg" && deepest === node.id && interactions.paths.enterEdit(node.id)) return;
    // Text under the pointer is edited straight away, however deep in frames it sits and whatever was selected:
    // entering one frame per double click left nested text needing several, and a selected text elsewhere was
    // edited instead of the one clicked.
    if (store.editText(deepest, { x, y, word: true })) return;
    // Enter the selected frame: select the next node down towards what was clicked. When nothing selected is on
    // the way to it (a shift double click, say), the first click already chose; going from the top would jump out
    // to the artboard.
    const path = store.path(deepest);
    const at = current ? path.indexOf(current) : -1;
    if (at === -1) return;
    const next = path[at + 1];
    if (!next || store.isLocked(next)) return;
    store.select([next]);
  }
}
