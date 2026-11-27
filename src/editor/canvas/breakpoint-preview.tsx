import { breakpointFrames, frameForWidth, px, renderNodeMarkup, type ShaderDraw } from "@straye/doc";
import { useLayoutEffect, useRef } from "react";
import { CloseIcon } from "../icons";
import { shaderPlayer } from "../shaders/scheduler";
import { useEditor, useView } from "../store";

// The live width preview of a responsive design (Preview in the Breakpoints section): under the design's frames,
// the design drawn at any width, with a handle on its right edge to drag that width. The layout shown is the frame
// whose range holds the width (breakpoints.ts), resized to it, so a drag across 768 switches to the tablet layout
// the moment a screen that wide would. It draws the doc's markup (render.ts), not editable nodes, and is never
// stored: it is this browser's view.

const MIN = 240;
const MAX = 2560;

export function WidthPreview() {
  const store = useEditor();
  const preview = useView((view) => view.widthPreview);
  const pageId = useView((view) => view.pageId);
  const zoom = useView((view) => view.camera.zoom);
  const tick = useView((view) => view.layoutTick);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const drawn = useRef<HTMLDivElement | null>(null);
  const theme = useView((view) => view.preview);

  const base = preview ? store.doc.rawNode(preview.baseId) : null;
  const frames = preview && base ? breakpointFrames(store.doc, preview.baseId) : [];
  const frame = preview ? frameForWidth(frames, preview.width) : null;
  // Drawn again as the doc changes (tick follows it); React leaves the DOM alone while the markup is the same.
  void tick;
  const markup =
    preview && frame
      ? renderNodeMarkup(store.doc, frame.id, { width: `${preview.width}px` }, store.doc.tokenDeclarations(theme))
          // Plain markup, not the editable nodes: it must not answer to the canvas's picking or measuring.
          .replace(/data-node-id=/g, "data-preview-id=")
      : "";

  // Shader fills in the markup are canvases holding what to draw (render.ts); the canvas's own shader player draws
  // them, as it draws the nodes' (shaders/layer.tsx), animated with the rest.
  useLayoutEffect(() => {
    const element = drawn.current;
    if (!element || !markup) return;
    const mounted = Array.from(
      element.querySelectorAll<HTMLCanvasElement>("canvas[data-shader-layer]"),
      (canvas, i) => {
        const handle = shaderPlayer.mount(canvas, `width-preview:${i}`);
        try {
          handle.update(JSON.parse(canvas.dataset.shader ?? "null") as ShaderDraw | null);
        } catch {
          handle.update(null);
        }
        return handle;
      },
    );
    return () => {
      for (const handle of mounted) handle.dispose();
    };
  }, [markup]);

  if (!preview || !base || base.pageId !== pageId || !frame || frames.length < 2) return null;

  // Under the lowest frame of the design, lined up with the base.
  let bottom = 0;
  // From the frames' own top and laid-out height, not the screen: during a pan the DOM still holds the old camera.
  for (const each of frames) {
    const node = store.node(each.id);
    const height = store.elements.get(each.id)?.offsetHeight ?? px(node?.styles.height) ?? 0;
    bottom = Math.max(bottom, (px(node?.styles.top) ?? 0) + height);
  }
  const left = px(base.styles.left) ?? 0;
  const top = bottom + 120 / zoom;
  const scale = 1 / zoom;

  return (
    <div
      data-width-preview=""
      className="absolute"
      style={{ left, top, width: preview.width }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div
        className="absolute bottom-full left-0 flex origin-bottom-left items-center gap-2 pb-1.5 font-sans text-xs leading-4 whitespace-nowrap text-text-2"
        style={{ transform: `scale(${scale})` }}
      >
        <span>Width preview</span>
        <span className="text-text-3">Shows the {frame.name} layout</span>
        <button
          type="button"
          aria-label="Close the width preview"
          className="flex size-5 items-center justify-center rounded-[5px] text-text-2 hover:bg-hover hover:text-text"
          onClick={() => store.set({ widthPreview: null })}
        >
          <CloseIcon size={11} />
        </button>
      </div>
      <div
        ref={drawn}
        className="pointer-events-none"
        style={{ boxShadow: "0 0 0 1px var(--color-line-soft)" }}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: the doc's own markup, drawn by render.ts with its SVGs sanitised.
        dangerouslySetInnerHTML={{ __html: markup }}
      />
      <div
        data-width-handle=""
        role="slider"
        aria-label="Preview width"
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        aria-valuenow={preview.width}
        tabIndex={0}
        className="absolute top-0 flex h-full cursor-ew-resize items-center"
        style={{ left: "100%", width: 24 * scale, marginLeft: 6 * scale }}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 100 : 10;
          const delta = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
          if (!delta) return;
          event.preventDefault();
          store.set({ widthPreview: { ...preview, width: clamp(preview.width + delta) } });
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.stopPropagation();
          event.preventDefault();
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Synthetic pointers can't be captured; moves still arrive.
          }
          drag.current = { x: event.clientX, width: preview.width };
        }}
        onPointerMove={(event) => {
          const state = drag.current;
          if (!state) return;
          const width = clamp(state.width + (event.clientX - state.x) / zoom);
          if (width !== preview.width) store.set({ widthPreview: { ...preview, width } });
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      >
        <div
          className="rounded-full bg-accent"
          style={{
            width: 8 * scale,
            height: 44 * scale,
            boxShadow: `0 0 0 ${2 * scale}px #FFFFFF, 0 ${scale}px ${3 * scale}px rgb(14 18 27 / 0.2)`,
          }}
        />
        <div
          className="ml-2 flex origin-left items-center gap-1.5 rounded-full bg-accent px-2 py-[3px] font-sans text-[11px] leading-[14px] whitespace-nowrap text-white shadow-[0_1px_2px_rgb(14_18_27/0.16)]"
          style={{ transform: `scale(${scale})` }}
        >
          <span className="font-mono font-medium">{preview.width}</span>
          <span className="text-white/80">{frame.name}</span>
        </div>
      </div>
    </div>
  );
}

const clamp = (width: number) => Math.round(Math.min(MAX, Math.max(MIN, width)));
