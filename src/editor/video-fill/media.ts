import {
  MAX_VIDEO_BYTES,
  normalizeVideoFill,
  VIDEO_TYPES,
  type VideoFill,
  type VideoFit,
  videoFitRect,
} from "@straye/doc";
import type { CanvasSink, Input, InputVideoTrack } from "mediabunny";
import type { EditorStore } from "../store";

// Reading clips in the browser for video fills: what an upload is (length, size, a poster still), stills at a
// chosen moment, and frames for video export, all decoded with Mediabunny (WebCodecs) rather than a <video> element,
// so a frame lands exactly at its timestamp and nothing waits on a seek.

export const VIDEO_ACCEPT = VIDEO_TYPES.join(",");

/** The longest side posters are kept at: plenty for a hero, small enough to upload in a blink. */
const POSTER_SIDE = 1600;

type Clip = { input: Input; track: InputVideoTrack };

async function openClip(source: Blob | string): Promise<Clip> {
  const { ALL_FORMATS, BlobSource, Input, UrlSource } = await import("mediabunny");
  const input = new Input({
    source: typeof source === "string" ? new UrlSource(source) : new BlobSource(source),
    formats: ALL_FORMATS,
  });
  const track = await input.getPrimaryVideoTrack();
  if (!track) {
    input.dispose();
    throw new Error("That file has no video in it.");
  }
  if (!(await track.canDecode())) {
    input.dispose();
    throw new Error("This browser can't play that video. Try an H.264 MP4 or a VP9 WebM.");
  }
  return { input, track };
}

/** A canvas as an image file. */
function canvasBlob(canvas: HTMLCanvasElement | OffscreenCanvas, type: string, quality = 0.86): Promise<Blob> {
  if ("convertToBlob" in canvas) return canvas.convertToBlob({ type, quality });
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The still came out empty."))), type, quality),
  );
}

/** A still of the clip at `time` seconds, at most POSTER_SIDE on its longest side. */
async function stillOf(clip: Clip, time: number): Promise<Blob> {
  const { CanvasSink } = await import("mediabunny");
  const width = await clip.track.getDisplayWidth();
  const height = await clip.track.getDisplayHeight();
  const ratio = Math.min(1, POSTER_SIDE / Math.max(width, height, 1));
  const sink = new CanvasSink(clip.track, {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
    fit: "fill",
  });
  const first = await clip.track.getFirstTimestamp();
  const frame = (await sink.getCanvas(Math.max(first, time))) ?? (await sink.getCanvas(first));
  if (!frame) throw new Error("The video has no frame to show at that time.");
  return canvasBlob(frame.canvas, "image/webp");
}

export type ClipInfo = { duration: number; width: number; height: number; poster: Blob };

/** What a clip about to be uploaded is: its length and size, and a poster still from its first moments. */
export async function readClip(file: Blob): Promise<ClipInfo> {
  const clip = await openClip(file);
  try {
    const duration = await clip.input.computeDuration();
    // A tenth of a second in, past the black first frame many clips fade up from.
    const poster = await stillOf(clip, Math.min(0.1, duration / 2));
    const [width, height] = await Promise.all([clip.track.getDisplayWidth(), clip.track.getDisplayHeight()]);
    return { duration, width, height, poster };
  } finally {
    clip.input.dispose();
  }
}

/** Why a file can't be a video fill, or null when it can. */
export function videoFileProblem(file: File): string | null {
  if (!(VIDEO_TYPES as readonly string[]).includes(file.type)) return "Video fills take MP4 or WebM files.";
  if (file.size > MAX_VIDEO_BYTES) return `Videos can be up to ${MAX_VIDEO_BYTES / 1024 / 1024} MB.`;
  return null;
}

/**
 * A VP9 WebM copy of a clip, for the MCP render page: Browser Rendering's Chromium has no H.264 decoder, so an MP4
 * fill would only ever export as its poster there. Encoded here with WebCodecs, key frames every second so the
 * render page can seek to any frame quickly; the sound, when there is any, as Opus (or dropped where the browser
 * can't encode it). `bitrate` is the source's own, in bits a second: VP9 holds the same picture in no more, so the
 * copy stays about the clip's size instead of tripling it at a fixed high quality.
 */
export async function webmCopy(file: Blob, bitrate: number, onProgress?: (done: number) => void): Promise<Blob> {
  const { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Output, WebMOutputFormat } = await import(
    "mediabunny"
  );
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  try {
    const conversion = await Conversion.init({
      input,
      output,
      video: { codec: "vp9", bitrate: Math.max(500_000, Math.round(bitrate)), keyFrameInterval: 1 },
      audio: { codec: "opus" },
    });
    if (!conversion.isValid) throw new Error("This browser can't make a WebM copy of that video.");
    if (onProgress) conversion.onProgress = onProgress;
    await conversion.execute();
    const buffer = output.target.buffer;
    if (!buffer) throw new Error("The WebM copy came out empty.");
    return new Blob([buffer], { type: "video/webm" });
  } finally {
    input.dispose();
  }
}

/**
 * Uploads a clip for a video fill: the file, a poster still captured from it, and for an MP4 a WebM copy (webmCopy),
 * all to R2 through the room's upload route. `base` carries the settings of a fill being replaced.
 */
export async function uploadVideoFill(store: EditorStore, file: File, base?: VideoFill): Promise<VideoFill> {
  const upload = store.upload;
  if (!upload) throw new Error("Uploads need a connection to the file.");
  const problem = videoFileProblem(file);
  if (problem) throw new Error(problem);
  const info = await readClip(file);
  const copy = file.type === "video/webm" ? null : await webmCopy(file, (file.size * 8) / Math.max(0.5, info.duration));
  if (copy && copy.size > MAX_VIDEO_BYTES)
    throw new Error(`Its WebM copy for exports came out over ${MAX_VIDEO_BYTES / 1024 / 1024} MB. Try a shorter clip.`);
  const [src, poster, webm] = await Promise.all([
    upload(file),
    upload(info.poster),
    copy ? upload(copy) : Promise.resolve(undefined),
  ]);
  const keep = base
    ? { fit: base.fit, loop: base.loop, muted: base.muted, autoplay: base.autoplay, speed: base.speed }
    : {};
  return normalizeVideoFill({
    ...keep,
    src,
    poster,
    ...(webm ? { webm } : {}),
    name: file.name,
    type: file.type,
    duration: Math.round(info.duration * 1000) / 1000,
    width: info.width,
    height: info.height,
  });
}

/** A new poster for a fill: the clip's frame at `time`, uploaded, remembered as the frame pictures show. */
export async function posterAt(store: EditorStore, fill: VideoFill, time: number): Promise<VideoFill> {
  if (!store.upload) throw new Error("Uploads need a connection to the file.");
  const clip = await openClip(fill.src);
  try {
    const poster = await store.upload(await stillOf(clip, time));
    return { ...fill, poster, frame: Math.round(time * 1000) / 1000 };
  } finally {
    clip.input.dispose();
  }
}

/**
 * A clip's frames drawn into a box, for video export: each frame fitted (cover, contain or fill) at the box's pixel
 * size. Frames are asked for in playback order, which Mediabunny decodes without seeking back.
 */
export class ClipFrames {
  private clip: Promise<Clip>;
  private sink: Promise<CanvasSink>;

  constructor(src: string, width: number, height: number, fit: VideoFit) {
    this.clip = openClip(src);
    this.sink = this.clip.then(async (clip) => {
      const { CanvasSink } = await import("mediabunny");
      return new CanvasSink(clip.track, {
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height)),
        fit,
        alpha: true,
        poolSize: 2,
      });
    });
  }

  async at(time: number): Promise<HTMLCanvasElement | OffscreenCanvas | null> {
    const sink = await this.sink;
    const clip = await this.clip;
    const frame = await sink.getCanvas(Math.max(await clip.track.getFirstTimestamp(), time));
    return frame?.canvas ?? null;
  }

  dispose() {
    void this.clip.then((clip) => clip.input.dispose()).catch(() => {});
  }
}

/** A picture drawn into a canvas the size of a box (in device pixels) as object-fit places it. */
export function drawFitted(
  image: CanvasImageSource & { width: number; height: number },
  source: { width: number; height: number },
  box: { width: number; height: number },
  fit: VideoFit,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(box.width));
  canvas.height = Math.max(1, Math.round(box.height));
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  const rect = videoFitRect(source, { width: canvas.width, height: canvas.height }, fit);
  context.drawImage(image, rect.sx, rect.sy, rect.sw, rect.sh, rect.dx, rect.dy, rect.dw, rect.dh);
  return canvas;
}

/** An image URL loaded, for drawing. */
export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The poster didn't load."));
    image.src = url;
  });
}
