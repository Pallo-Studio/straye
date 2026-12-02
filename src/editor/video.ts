import { type ShaderDraw, videoTimeAt } from "@straye/doc";
import {
  BufferTarget,
  CanvasSource,
  canEncodeVideo,
  getFirstEncodableVideoCodec,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  type VideoCodec,
  WebMOutputFormat,
} from "mediabunny";
import { createContext, destroyContext, domToCanvas } from "modern-screenshot";
import { freezeEmbedLayers } from "./embeds/freeze";
import { rivePlayer } from "./embeds/rive-player";
import { isolateForExport } from "./export";
import { videoFrames, videoSize } from "./export-sizes";
import { drawShaderFrame, shaderPlayer } from "./shaders/scheduler";
import type { EditorStore } from "./store";
import { layerFill } from "./video-fill/layer";
import { ClipFrames } from "./video-fill/media";

// Video export (the Video panel): any node to MP4 (opaque, over the page's background) or WebM (transparent), in
// the browser. Each frame redraws the node's shader fills for that moment, then the node is drawn as the image
// exports draw it (modern-screenshot) and handed to WebCodecs through Mediabunny, which muxes the file. A node with
// no shaders is drawn once and held for the whole clip. Video fills play along: each frame takes the clip's frame for
// that moment (from its start time, at its speed, looping), decoded exactly with Mediabunny.

export type VideoFormat = "mp4" | "webm";

export type VideoOptions = {
  format: VideoFormat;
  /** Seconds, 1 to 300, the same bounds the MCP server accepts. */
  duration: number;
  fps: number;
  /** An export size: "1x", "2x", "1080p", "720w" (export-sizes.ts). */
  size: string;
  /** The page colour MP4 frames are drawn over (it has no transparency). */
  background: string;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
};

export type VideoResult = { blob: Blob; width: number; height: number; frames: number; codec: VideoCodec };

const MP4_CODECS: VideoCodec[] = ["avc", "hevc", "vp9", "av1"];
const WEBM_CODECS: VideoCodec[] = ["vp9", "vp8", "av1"];

/** Which codec a format records with here, or why it can't. */
export async function pickCodec(format: VideoFormat): Promise<{ codec: VideoCodec; alpha: boolean } | string> {
  if (typeof VideoEncoder === "undefined") return "This browser can't encode video (no WebCodecs).";
  if (format === "webm") {
    for (const codec of WEBM_CODECS) if (await canEncodeVideo(codec, { alpha: "keep" })) return { codec, alpha: true };
    const codec = await getFirstEncodableVideoCodec(WEBM_CODECS);
    return codec ? { codec, alpha: false } : "This browser can't encode WebM video.";
  }
  const codec = await getFirstEncodableVideoCodec(MP4_CODECS);
  return codec ? { codec, alpha: false } : "This browser can't encode MP4 video.";
}

export async function recordVideo(store: EditorStore, id: string, options: VideoOptions): Promise<VideoResult> {
  // Its artboard may be off screen and so not mounted (canvas/board-plan.ts): it is mounted while this reads it.
  const release = await store.mounted([id]);
  try {
    return await recordVideoMounted(store, id, options);
  } finally {
    release();
  }
}

async function recordVideoMounted(store: EditorStore, id: string, options: VideoOptions): Promise<VideoResult> {
  const element = store.elements.get(id);
  if (!element) throw new Error("That layer isn't on the canvas right now.");
  const picked = await pickCodec(options.format);
  if (typeof picked === "string") throw new Error(picked);
  await document.fonts?.ready;

  const { width, height, ratio } = videoSize(options.size, element.offsetWidth, element.offsetHeight);
  const total = videoFrames(options.duration, options.fps);
  const { copy, dispose } = isolateForExport(element);
  const sources = Array.from(element.querySelectorAll<HTMLCanvasElement>("canvas[data-shader-layer]"));
  const targets = Array.from(copy.querySelectorAll<HTMLCanvasElement>("canvas[data-shader-layer]"));
  // The copy's shader layers become pictures, redrawn for every frame.
  const layers = sources
    .map((source, i) => ({ draw: shaderPlayer.drawFor(source), source, target: targets[i] }))
    .filter((layer): layer is { draw: ShaderDraw; source: HTMLCanvasElement; target: HTMLCanvasElement } =>
      Boolean(layer.draw && layer.target),
    )
    .map((layer) => {
      const picture = document.createElement("img");
      picture.style.cssText = layer.target.style.cssText;
      layer.target.replaceWith(picture);
      return { ...layer, picture };
    });
  // The copy's video layers become pictures too, one clip frame per video frame.
  const videoSources = Array.from(element.querySelectorAll<HTMLVideoElement>("video[data-video-layer]"));
  const videoTargets = Array.from(copy.querySelectorAll<HTMLVideoElement>("video[data-video-layer]"));
  const clips = videoSources.flatMap((source, i) => {
    const fill = layerFill(source, (nodeId) => store.node(nodeId));
    const target = videoTargets[i];
    if (!fill || !target) return [];
    const picture = document.createElement("img");
    picture.setAttribute("data-video-layer", "");
    picture.style.cssText = target.style.cssText;
    picture.style.objectFit = "fill";
    target.replaceWith(picture);
    const frames = new ClipFrames(fill.src, source.clientWidth * ratio, source.clientHeight * ratio, fill.fit);
    return [{ fill, picture, frames }];
  });
  // And its Rive embeds, each a scene of its own stepped from the start to every frame's moment.
  const embedSources = Array.from(element.querySelectorAll<HTMLCanvasElement>("canvas[data-embed-layer]"));
  const embedTargets = Array.from(copy.querySelectorAll<HTMLCanvasElement>("canvas[data-embed-layer]"));
  const embeds = (
    await Promise.all(
      embedSources.map(async (source, i) => {
        const target = embedTargets[i];
        const stepper = target ? await rivePlayer.stepper(source, ratio) : null;
        if (!target || !stepper) return [];
        const picture = document.createElement("img");
        picture.setAttribute("data-embed-layer", "");
        picture.style.cssText = target.style.cssText;
        target.replaceWith(picture);
        return [{ stepper, picture }];
      }),
    )
  ).flat();
  // Spline scenes run on the runtime's own clock, which can't be stepped: each shows its poster for the whole clip.
  await freezeEmbedLayers(element, copy, ratio, "div[data-embed-layer]");
  const animated = layers.some((layer) => layer.draw.speed !== 0) || clips.length > 0 || embeds.length > 0;

  const frame = document.createElement("canvas");
  frame.width = width;
  frame.height = height;
  const context = frame.getContext("2d", { alpha: options.format === "webm" });
  if (!context) throw new Error("The browser couldn't make a drawing surface.");

  const output = new Output({
    format: options.format === "mp4" ? new Mp4OutputFormat({ fastStart: "in-memory" }) : new WebMOutputFormat(),
    target: new BufferTarget(),
  });
  const source = new CanvasSource(frame, {
    codec: picked.codec,
    quality: QUALITY_HIGH,
    ...(picked.alpha ? { alpha: "keep" as const } : {}),
  });
  output.addVideoTrack(source, { frameRate: options.fps });
  await output.start();

  const shot = await createContext(copy, {
    width: element.offsetWidth,
    height: element.offsetHeight,
    scale: ratio,
    autoDestruct: false,
  });
  let still: HTMLCanvasElement | null = null;
  try {
    for (let i = 0; i < total; i++) {
      if (options.signal?.aborted) throw new DOMException("The video export was cancelled.", "AbortError");
      const seconds = i / options.fps;
      if (!still || animated) {
        await Promise.all(
          layers.map(async (layer) => {
            const time = layer.draw.frame / 1000 + seconds * layer.draw.speed;
            const drawn = await drawShaderFrame(
              layer.draw,
              layer.source.clientWidth,
              layer.source.clientHeight,
              ratio,
              time,
            );
            if (!drawn) return;
            layer.picture.src = drawn.toDataURL("image/png");
            await layer.picture.decode().catch(() => {});
          }),
        );
        await Promise.all(
          clips.map(async (clip) => {
            const drawn = await clip.frames.at(videoTimeAt(clip.fill, seconds));
            if (!drawn) return;
            clip.picture.src = await canvasUrl(drawn, clip.fill.fit === "cover" ? "image/jpeg" : "image/png");
            await clip.picture.decode().catch(() => {});
          }),
        );
        await Promise.all(
          embeds.map(async (embed) => {
            embed.picture.src = embed.stepper.at(seconds).toDataURL("image/png");
            await embed.picture.decode().catch(() => {});
          }),
        );
        still = await domToCanvas(shot);
      }
      context.clearRect(0, 0, width, height);
      if (options.format === "mp4") {
        context.fillStyle = options.background;
        context.fillRect(0, 0, width, height);
      }
      context.drawImage(still, 0, 0, width, height);
      await source.add(seconds, 1 / options.fps);
      options.onProgress?.(i + 1, total);
    }
    await output.finalize();
  } catch (error) {
    await output.cancel().catch(() => {});
    throw error;
  } finally {
    destroyContext(shot);
    for (const clip of clips) clip.frames.dispose();
    for (const embed of embeds) embed.stepper.dispose();
    dispose();
    shaderPlayer.gl()?.trim();
  }
  const buffer = output.target.buffer;
  if (!buffer) throw new Error("The video came out empty.");
  return {
    blob: new Blob([buffer], { type: options.format === "mp4" ? "video/mp4" : "video/webm" }),
    width,
    height,
    frames: total,
    codec: picked.codec,
  };
}

/** A decoded frame as a URL an <img> can show: JPEG when it fills its box, PNG when letterboxed (transparent). */
async function canvasUrl(canvas: HTMLCanvasElement | OffscreenCanvas, type: string): Promise<string> {
  if ("toDataURL" in canvas) return canvas.toDataURL(type, 0.92);
  const blob = await canvas.convertToBlob({ type, quality: 0.92 });
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(blob);
  });
}
