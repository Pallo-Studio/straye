import {
  BufferTarget,
  EncodedPacket,
  EncodedVideoPacketSource,
  Mp4OutputFormat,
  Output,
  type VideoCodec,
  WebMOutputFormat,
} from "mediabunny";
import { nameShim, type RenderPage } from "../render/page";
import { animationPageScript } from "./animations";
import { type BrowserEnv, base64, load, type Rect, ratioFor, rectOf, withPage } from "./browser";
import { embedFrameScript, installPageEmbeds } from "./embeds";
import { createGifEncoder } from "./gif";
import { ToolError } from "./results";
import { installPageShaders } from "./shaders";

// MCP export with type "video": the node recorded in a live browser tab (the self-hosted Chromium renderer). For every frame the render page redraws its
// shader fills for that moment and Chromium screenshots the node, exactly as get_screenshot draws it (fonts and
// all); the page then encodes the picture with its own WebCodecs and keeps the packets, which come back to the
// Node action at the end to be muxed into MP4 or WebM by Mediabunny. WebM keeps transparency the way Mediabunny writes
// it: a second VP9 stream of the alpha channel, carried as each block's alpha side data. Recording has a time
// budget: after the first frames the whole clip's time is projected, and a clip that would run past the budget is
// refused with the numbers, rather than left to time out. Video fills play too: the render page marks each with a clip
// Chromium can decode (the WebM copy an MP4 gets on upload, packages/doc video.ts), which becomes a <video> stepped
// to each frame's moment, from the fill's start at its speed, looping, before the screenshot. CSS animations step
// with them: every animation on the page is paused and seeked to the frame's moment (animations.ts), so a frame
// shows exactly that time however long the screenshot took. GIF frames are encoded in the page too (gif.ts), each
// drawn over the page background, and come back as the finished file.

export type VideoJob = {
  nodeId: string;
  format: "mp4" | "webm" | "gif";
  scale: string;
  durationSeconds: number;
  fps: number;
};
export type Recorded = {
  codec: VideoCodec;
  width: number;
  height: number;
  config: { codec: string; description?: string; codedWidth?: number; codedHeight?: number };
  packets: { key: boolean; timestamp: number; duration: number; data: string; alpha?: string }[];
};

/** How long a recording may run in the browser before it's refused (ms). */
export const RECORD_BUDGET_MS = 150_000;
const VIDEO_MAX_SIDE = 3840;
/** Frames timed before the projection is made. */
const SAMPLE_FRAMES = 5;

/** The frame size for a node at an export scale: held to 3840 on the long side, even pixels. */
export function videoFrameSize(scale: string, rect: { width: number; height: number }) {
  let ratio = ratioFor(scale, { x: 0, y: 0, ...rect });
  const longest = Math.max(rect.width, rect.height) * ratio;
  if (longest > VIDEO_MAX_SIDE) ratio *= VIDEO_MAX_SIDE / longest;
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  return { width: even(rect.width * ratio), height: even(rect.height * ratio), ratio };
}

/** Null when a clip fits the budget at this pace, else the refusal, with the numbers. */
export function budgetCheck(frames: number, msPerFrame: number, budget = RECORD_BUDGET_MS): string | null {
  const projected = frames * msPerFrame;
  if (projected <= budget) return null;
  return `Recording this video in the browser would take about ${Math.round(projected / 1000)} s (${frames} frames at ${Math.round(msPerFrame)} ms each), over the ${Math.round(budget / 1000)} s it may run. Shorten it, lower its scale, or record it from the editor's Video section.`;
}

// ---- In the page (self-contained: their source is evaluated there) ----

type Encoding = {
  width: number;
  height: number;
  fps: number;
  format: "mp4" | "webm";
  background: string;
};

/** Sets up the encoders on window.__strayeVideo; returns the codec chosen, or throws why there is none. */
async function startEncoding(options: Encoding): Promise<string> {
  const { width, height, fps } = options;
  if (typeof VideoEncoder === "undefined") throw new Error("this browser has no WebCodecs VideoEncoder");
  const toBase64 = (bytes: Uint8Array) => {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  };
  const candidates: [string, string][] =
    options.format === "mp4"
      ? [
          ["avc", "avc1.640034"],
          ["avc", "avc1.4d0034"],
          ["avc", "avc1.42003e"],
          ["vp9", "vp09.00.51.08"],
        ]
      : [
          ["vp9", "vp09.00.51.08"],
          ["vp8", "vp8"],
        ];
  const bitrate = Math.round(width * height * fps * 0.12);
  let chosen: { codec: string; config: VideoEncoderConfig } | null = null;
  for (const [codec, codecString] of candidates) {
    const config: VideoEncoderConfig = { codec: codecString, width, height, bitrate, framerate: fps };
    if (codec === "avc") config.avc = { format: "avc" };
    const support = await VideoEncoder.isConfigSupported(config).catch(() => null);
    if (support?.supported) {
      chosen = { codec, config };
      break;
    }
  }
  if (!chosen) throw new Error(`this browser can't encode ${options.format} video`);

  const state = {
    codec: chosen.codec,
    options,
    packets: [] as { key: boolean; timestamp: number; duration: number; data: string; alpha?: string }[],
    alphas: [] as string[],
    decoder: null as null | { codec: string; description?: string; codedWidth?: number; codedHeight?: number },
    failure: null as unknown,
    color: null as VideoEncoder | null,
    alpha: null as VideoEncoder | null,
    canvas: document.createElement("canvas"),
    toBase64,
  };
  state.canvas.width = width;
  state.canvas.height = height;
  state.color = new VideoEncoder({
    output: (chunk, meta) => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      const description = meta?.decoderConfig?.description;
      if (meta?.decoderConfig && !state.decoder) {
        state.decoder = {
          codec: meta.decoderConfig.codec,
          codedWidth: meta.decoderConfig.codedWidth,
          codedHeight: meta.decoderConfig.codedHeight,
          ...(description
            ? {
                description: toBase64(
                  ArrayBuffer.isView(description)
                    ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
                    : new Uint8Array(description),
                ),
              }
            : {}),
        };
      }
      state.packets.push({
        key: chunk.type === "key",
        timestamp: chunk.timestamp / 1e6,
        duration: (chunk.duration ?? 1e6 / fps) / 1e6,
        data: toBase64(bytes),
      });
    },
    error: (error) => {
      state.failure = error;
    },
  });
  state.color.configure(chosen.config);
  if (options.format === "webm") {
    // Transparency: the alpha channel as a second, grey stream (Mediabunny's layout for WebM alpha).
    state.alpha = new VideoEncoder({
      output: (chunk) => {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        state.alphas.push(toBase64(bytes));
      },
      error: (error) => {
        state.failure = error;
      },
    });
    state.alpha.configure(chosen.config);
  }
  (window as unknown as { __strayeVideo: typeof state }).__strayeVideo = state;
  return chosen.codec;
}

/**
 * Swaps every video fill with a playable clip (data-video-clip, from @straye/doc render.ts) for a <video> of it, and
 * waits until each can show a frame. Returns how many. Clips that fail to load keep their poster.
 */
async function installVideos(): Promise<number> {
  const layers = Array.from(document.querySelectorAll<HTMLElement>("[data-video-clip]"));
  const ready = layers.map(async (layer) => {
    const clip = JSON.parse(layer.dataset.videoClip ?? "{}") as { src?: string };
    if (!clip.src) return 0;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    video.style.cssText = layer.style.cssText;
    video.dataset.videoClip = layer.dataset.videoClip ?? "";
    video.src = clip.src;
    const loaded = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 15_000);
      const done = (ok: boolean) => {
        clearTimeout(timer);
        resolve(ok);
      };
      video.addEventListener("loadeddata", () => done(true), { once: true });
      video.addEventListener("error", () => done(false), { once: true });
    });
    if (!loaded) return 0;
    layer.replaceWith(video);
    return 1;
  });
  return (await Promise.all(ready)).reduce<number>((sum, n) => sum + n, 0);
}

/** Steps every installed clip to where it is after `seconds` of play (packages/doc video.ts videoTimeAt). */
async function seekVideos(seconds: number): Promise<void> {
  const videos = Array.from(document.querySelectorAll<HTMLVideoElement>("video[data-video-clip]"));
  await Promise.all(
    videos.map(async (video) => {
      const clip = JSON.parse(video.dataset.videoClip ?? "{}") as {
        start?: number;
        speed?: number;
        loop?: boolean;
        duration?: number | null;
      };
      const start = Math.max(0, clip.start ?? 0);
      const travelled = Math.max(0, seconds) * (clip.speed || 1);
      const duration = clip.duration || video.duration || 0;
      let time = start + travelled;
      if (duration > start)
        time = clip.loop === false ? Math.min(duration, time) : start + (travelled % (duration - start));
      // The last frame sits a hair before the end; asking for the end itself shows nothing in some decoders.
      const target = Math.min(time, Math.max(0, (video.duration || duration) - 0.001));
      if (Math.abs(video.currentTime - target) < 0.0005 && video.readyState >= 2) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5_000);
        video.addEventListener(
          "seeked",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
        video.currentTime = target;
      });
    }),
  );
}

/** Encodes frame `index` from a screenshot (base64 PNG or JPEG). */
async function encodeFrame(picture: string, mime: string, index: number): Promise<void> {
  const state = (window as unknown as { __strayeVideo: Record<string, unknown> }).__strayeVideo as unknown as {
    options: Encoding;
    failure: unknown;
    color: VideoEncoder;
    alpha: VideoEncoder | null;
    canvas: HTMLCanvasElement;
  };
  if (state.failure) throw state.failure;
  const { width, height, fps } = state.options;
  const bytes = Uint8Array.from(atob(picture), (char) => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
  const context = state.canvas.getContext("2d", { willReadFrequently: !!state.alpha });
  if (!context) throw new Error("the page couldn't make a drawing surface");
  context.clearRect(0, 0, width, height);
  if (!state.alpha) {
    context.fillStyle = state.options.background;
    context.fillRect(0, 0, width, height);
  }
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const timestamp = Math.round((index * 1e6) / fps);
  const duration = Math.round(1e6 / fps);
  const keyFrame = index % (fps * 2) === 0;
  const frame = new VideoFrame(state.canvas, { timestamp, duration, alpha: "discard" });
  state.color.encode(frame, { keyFrame });
  frame.close();
  if (state.alpha) {
    // The alpha channel straight into the luma plane of an I420 frame (chroma neutral). Drawn as a grey picture
    // instead, the encoder's RGB to YUV conversion would squeeze it into video range, 16 to 235, and transparent
    // pixels would decode as 6% opaque.
    const data = context.getImageData(0, 0, width, height).data;
    const planes = new Uint8Array(width * height * 1.5);
    for (let p = 0, i = 3; p < width * height; p++, i += 4) planes[p] = data[i] ?? 255;
    planes.fill(128, width * height);
    const alphaFrame = new VideoFrame(planes, {
      format: "I420",
      codedWidth: width,
      codedHeight: height,
      timestamp,
      duration,
    });
    state.alpha.encode(alphaFrame, { keyFrame });
    alphaFrame.close();
  }
  if (state.color.encodeQueueSize > 6) await state.color.flush();
}

/** Flushes the encoders and hands back everything they made. */
async function finishEncoding(): Promise<Omit<Recorded, "width" | "height"> & { failure?: string }> {
  const state = (window as unknown as { __strayeVideo: Record<string, unknown> }).__strayeVideo as unknown as {
    codec: string;
    color: VideoEncoder;
    alpha: VideoEncoder | null;
    packets: Recorded["packets"];
    alphas: string[];
    decoder: Recorded["config"] | null;
    failure: unknown;
  };
  await state.color.flush();
  await state.alpha?.flush();
  state.color.close();
  state.alpha?.close();
  if (state.failure) throw state.failure;
  if (!state.decoder) throw new Error("the encoder returned no configuration");
  if (state.alpha)
    for (const [i, packet] of state.packets.entries()) {
      packet.alpha = state.alphas[i];
    }
  return { codec: state.codec as VideoCodec, config: state.decoder, packets: state.packets };
}

/** Sets up the GIF encoder (gif.ts, its source handed in) on window.__strayeGif, with a canvas to draw frames on. */
function gifSetup(width: number, height: number, fps: number, background: string): string {
  const source = createGifEncoder.toString();
  return `(() => { ${nameShim(source)} const canvas = document.createElement("canvas"); canvas.width = ${width}; canvas.height = ${height}; window.__strayeGif = { encoder: (${source})(${width}, ${height}, ${fps}), canvas, background: ${JSON.stringify(background)} }; return true; })()`;
}

/** Adds one frame (a base64 screenshot) to the GIF, drawn over the background. */
async function gifFrame(picture: string, mime: string): Promise<void> {
  const state = (window as unknown as { __strayeGif: Record<string, unknown> }).__strayeGif as unknown as {
    encoder: { addFrame(rgba: Uint8ClampedArray): void };
    canvas: HTMLCanvasElement;
    background: string;
  };
  const { canvas } = state;
  const bytes = Uint8Array.from(atob(picture), (char) => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("the page couldn't make a drawing surface");
  context.fillStyle = state.background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  state.encoder.addFrame(context.getImageData(0, 0, canvas.width, canvas.height).data);
}

/** The finished GIF, as base64. */
function gifFinish(): string {
  const state = (window as unknown as { __strayeGif: { encoder: { finish(): Uint8Array } } }).__strayeGif;
  const bytes = state.encoder.finish();
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** A page function as an expression to evaluate (a no-op __name for bundlers that keep function names). */
function call(fn: (...args: never[]) => unknown, ...args: unknown[]): string {
  return `(() => { ${nameShim(fn.toString())} return (${fn.toString()})(${args.map((arg) => JSON.stringify(arg)).join(", ")}); })()`;
}

// ---- In the Node action ----

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** Packets from the page into an MP4 or WebM file. */
export async function muxVideo(format: "mp4" | "webm", recorded: Recorded, fps: number): Promise<Uint8Array> {
  const output = new Output({
    format: format === "mp4" ? new Mp4OutputFormat({ fastStart: "in-memory" }) : new WebMOutputFormat(),
    target: new BufferTarget(),
  });
  const source = new EncodedVideoPacketSource(recorded.codec);
  output.addVideoTrack(source, { frameRate: fps });
  await output.start();
  let first = true;
  for (const packet of recorded.packets) {
    const sideData = packet.alpha ? { alpha: fromBase64(packet.alpha) } : undefined;
    const encoded = new EncodedPacket(
      fromBase64(packet.data),
      packet.key ? "key" : "delta",
      packet.timestamp,
      packet.duration,
      undefined,
      undefined,
      sideData,
    );
    if (!first) {
      await source.add(encoded);
      continue;
    }
    first = false;
    await source.add(encoded, {
      decoderConfig: {
        codec: recorded.config.codec,
        codedWidth: recorded.config.codedWidth ?? recorded.width,
        codedHeight: recorded.config.codedHeight ?? recorded.height,
        ...(recorded.config.description ? { description: fromBase64(recorded.config.description) } : {}),
      },
    });
  }
  await output.finalize();
  const buffer = output.target.buffer;
  if (!buffer) throw new Error("The video came out empty.");
  return new Uint8Array(buffer);
}

/** Records one node as a GIF: the same frames as a video, encoded in the page. */
async function recordGif(
  page: RenderPage,
  html: string,
  job: VideoJob,
  background: string,
  frames: number,
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const rect: Rect = await rectOf(page, job.nodeId);
  const size = videoFrameSize(job.scale, rect);
  await page.setViewport({
    width: Math.max(1, Math.ceil(rect.x + rect.width)),
    height: Math.max(1, Math.ceil(rect.y + rect.height)),
    deviceScaleFactor: size.ratio,
  });
  await installPageShaders(page);
  const clips = (await page.evaluate(call(installVideos as never))) as number;
  const embeds = await installPageEmbeds(page, html);
  await page.evaluate(gifSetup(size.width, size.height, job.fps, background));
  const started = Date.now();
  for (let i = 0; i < frames; i++) {
    await stepFrame(page, size.ratio, i / job.fps, clips, embeds);
    const picture = base64(await page.screenshot({ clip: rect, type: "png", omitBackground: true }));
    await page.evaluate(call(gifFrame as never, picture, "image/png"));
    if (i === SAMPLE_FRAMES - 1 && frames > SAMPLE_FRAMES) {
      const refusal = budgetCheck(frames, (Date.now() - started) / SAMPLE_FRAMES);
      if (refusal) throw new ToolError(refusal);
    }
  }
  const encoded = (await page.evaluate(call(gifFinish as never))) as string;
  return { bytes: fromBase64(encoded), width: size.width, height: size.height };
}

/**
 * Puts the page at one moment: shaders drawn, video fills and CSS animations seeked, and Rive embeds stepped (from
 * their start, at 60 steps a second, embeds.ts) to `seconds` in.
 */
async function stepFrame(
  page: RenderPage,
  ratio: number,
  seconds: number,
  clips: number,
  embeds: boolean,
): Promise<void> {
  await page.evaluate(`window.__strayeDrawShaders(${ratio}, ${seconds})`);
  if (clips) await page.evaluate(call(seekVideos as never, seconds));
  if (embeds) await page.evaluate(embedFrameScript(ratio, seconds));
  await page.evaluate(animationPageScript(seconds * 1000));
}

async function record(
  page: RenderPage,
  html: string,
  job: VideoJob,
  background: string,
  frames: number,
): Promise<Recorded> {
  const rect: Rect = await rectOf(page, job.nodeId);
  const size = videoFrameSize(job.scale, rect);
  // The viewport holds the node at the frame's density, so each screenshot comes out at the video's size.
  await page.setViewport({
    width: Math.max(1, Math.ceil(rect.x + rect.width)),
    height: Math.max(1, Math.ceil(rect.y + rect.height)),
    deviceScaleFactor: size.ratio,
  });
  await installPageShaders(page);
  const clips = (await page.evaluate(call(installVideos as never))) as number;
  const embeds = await installPageEmbeds(page, html);
  const mime = job.format === "webm" ? "image/png" : "image/jpeg";
  await page.evaluate(
    call(startEncoding as never, {
      width: size.width,
      height: size.height,
      fps: job.fps,
      format: job.format === "gif" ? "mp4" : job.format,
      background,
    }),
  );
  const started = Date.now();
  for (let i = 0; i < frames; i++) {
    await stepFrame(page, size.ratio, i / job.fps, clips, embeds);
    const picture = base64(
      await page.screenshot({
        clip: rect,
        ...(job.format === "webm" ? { type: "png", omitBackground: true } : { type: "jpeg", quality: 92 }),
      }),
    );
    await page.evaluate(call(encodeFrame as never, picture, mime, i));
    if (i === SAMPLE_FRAMES - 1 && frames > SAMPLE_FRAMES) {
      const refusal = budgetCheck(frames, (Date.now() - started) / SAMPLE_FRAMES);
      if (refusal) throw new ToolError(refusal);
    }
  }
  const finished = (await page.evaluate(call(finishEncoding as never))) as Omit<Recorded, "width" | "height">;
  return { ...finished, width: size.width, height: size.height };
}

/** Records one node of a render page to a video file. */
export async function renderVideo(
  env: BrowserEnv,
  html: string,
  job: VideoJob,
  background: string,
): Promise<{ bytes: Uint8Array; contentType: string; width: number; height: number; frames: number }> {
  const frames = Math.round(Math.min(300, Math.max(1, job.durationSeconds)) * job.fps);
  // Hundreds of evaluate and screenshot steps in one page: a REST renderer would load the page afresh for each.
  if (env.renderer && !env.renderer.live)
    throw new ToolError(
      "Video export needs a live browser: set CHROMIUM_URL to a self-hosted Chromium. Cloudflare Browser Rendering's REST API draws one picture per call. Or record it from the editor's Video section.",
    );
  if (job.format === "gif") {
    const gif = await withPage(env, async (page) => {
      await load(page, html);
      try {
        return await recordGif(page, html, job, background, frames);
      } catch (error) {
        if (error instanceof ToolError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw new ToolError(`GIF export failed in the browser: ${message.replace(/^Error:\s*/, "")}`);
      }
    });
    return { bytes: gif.bytes, contentType: "image/gif", width: gif.width, height: gif.height, frames };
  }
  const recorded = await withPage(env, async (page) => {
    await load(page, html);
    try {
      return await record(page, html, job, background, frames);
    } catch (error) {
      if (error instanceof ToolError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new ToolError(`Video export failed in the browser: ${message.replace(/^Error:\s*/, "")}`);
    }
  });
  const bytes = await muxVideo(job.format, recorded, job.fps);
  return {
    bytes,
    contentType: job.format === "mp4" ? "video/mp4" : "video/webm",
    width: recorded.width,
    height: recorded.height,
    frames,
  };
}
