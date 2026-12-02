import type { Styles } from "./types";

// Video fills: a clip uploaded to R2 (an MP4 or WebM) drawn behind a frame's or rectangle's content, like a shader
// fill, on its own layer at z-index -1 in the node's isolated stacking context: over the node's background fills,
// under its children. The canvas plays it with a <video>; pictures of the node (image exports, thumbnails, the MCP
// render page) draw the poster captured on upload, or the frame at `frame` seconds when one is set; video exports
// step through the clip frame by frame (videoTimeAt).

export const VIDEO_FITS = ["cover", "contain", "fill"] as const;
export type VideoFit = (typeof VIDEO_FITS)[number];

export const VIDEO_TYPES = ["video/mp4", "video/webm"] as const;
export type VideoType = (typeof VIDEO_TYPES)[number];

/** The largest clip an upload takes. Workers read the body into memory, so this stays well under their 128 MB. */
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

export const VIDEO_SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export type VideoFill = {
  /** The clip: an upload's asset URL (.../assets/<fileId>/<key>.mp4, convex/lib/assets.ts), or an https URL. */
  src: string;
  /** A still of the clip captured on upload (an uploaded image URL), which pictures of the node draw. */
  poster?: string;
  /**
   * A VP9 WebM copy of an MP4 clip, made in the browser on upload and stored next to it, which the MCP render page
   * plays for video exports: Browser Rendering's Chromium has no H.264 decoder. A WebM upload needs none.
   */
  webm?: string;
  /** The uploaded file's name, shown in the fill row. */
  name?: string;
  type?: VideoType;
  /** The clip's length in seconds, and its own size, read on upload. */
  duration?: number;
  width?: number;
  height?: number;
  fit: VideoFit;
  loop: boolean;
  muted: boolean;
  autoplay: boolean;
  /** Playback rate, 0.1 to 4. */
  speed: number;
  /** Where playback starts (and loops back to), in seconds. */
  start: number;
  /** The moment exports and thumbnails show, in seconds. Absent: the poster. */
  frame?: number;
  /** Its place in the fill stack: how many CSS fills draw over it (fills.ts). Absent or 0: on top of them all. */
  position?: number;
};

export const VIDEO_DEFAULTS: Omit<VideoFill, "src"> = {
  fit: "cover",
  loop: true,
  muted: true,
  autoplay: true,
  speed: 1,
  start: 0,
};

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value)
    ? value
    : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))
      ? Number(value)
      : undefined;

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** Whether a URL can be a clip or poster: an uploaded asset, an https link, or (for agents' tests) a blob or data URL. */
function mediaUrl(value: unknown, what: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${what} is a URL.`);
  // An upload's full address (get_computed_styles and copied code give the app's origin) goes back to its path.
  const url = value.trim().replace(/^https?:\/\/[^/\s]+(?=\/api\/assets\/assets\/)/i, "");
  if (/^\/api\/assets\/assets\/[\w-]+\/[a-f0-9]{24}\.\w+$/.test(url)) return url;
  if (/^https:\/\/[^\s"'<>]+$/i.test(url)) return url;
  // An upload's asset URL (convex/lib/assets.ts), which is plain http on a local deployment.
  if (/^http:\/\/[^\s"'<>/]+(\/[^\s"'<>]*)?\/assets\/[\w-]+\/[a-f0-9]{24}\.\w+$/i.test(url)) return url;
  if (/^(blob:|data:(video|image)\/)/i.test(url)) return url;
  throw new Error(`${what} must be an uploaded asset's URL or an https URL.`);
}

/**
 * A video fill from anything an agent, a paste or the doc hands over, with defaults filled in. Throws with what to
 * fix: an unknown key, a fit that isn't one of cover, contain or fill, a speed out of range.
 */
export function normalizeVideoFill(input: unknown): VideoFill {
  if (!input || typeof input !== "object") throw new Error('A video fill is an object like {"src":"https://..."}.');
  const raw = input as Record<string, unknown>;
  const known = new Set([
    "src",
    "poster",
    "webm",
    "name",
    "type",
    ...Object.keys(VIDEO_DEFAULTS),
    "duration",
    "width",
    "height",
    "frame",
    "position",
  ]);
  for (const key of Object.keys(raw)) if (!known.has(key)) throw new Error(`A video fill has no "${key}".`);
  const fill: VideoFill = { src: mediaUrl(raw.src, "src"), ...VIDEO_DEFAULTS };
  if (raw.poster !== undefined && raw.poster !== null && raw.poster !== "")
    fill.poster = mediaUrl(raw.poster, "poster");
  if (raw.webm !== undefined && raw.webm !== null && raw.webm !== "") fill.webm = mediaUrl(raw.webm, "webm");
  if (typeof raw.name === "string" && raw.name.trim()) fill.name = raw.name.trim().slice(0, 120);
  if (raw.type !== undefined) {
    if (!VIDEO_TYPES.includes(raw.type as VideoType)) throw new Error("type is video/mp4 or video/webm.");
    fill.type = raw.type as VideoType;
  }
  if (raw.fit !== undefined) {
    if (!VIDEO_FITS.includes(raw.fit as VideoFit)) throw new Error("fit is one of cover, contain, fill.");
    fill.fit = raw.fit as VideoFit;
  }
  for (const key of ["loop", "muted", "autoplay"] as const) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value !== "boolean" && value !== "true" && value !== "false")
      throw new Error(`${key} is true or false.`);
    fill[key] = value === true || value === "true";
  }
  if (raw.speed !== undefined) {
    const speed = finite(raw.speed);
    if (speed === undefined || speed < 0.1 || speed > 4) throw new Error("speed is a playback rate from 0.1 to 4.");
    fill.speed = round3(speed);
  }
  for (const key of ["start", "frame", "duration"] as const) {
    if (raw[key] === undefined || raw[key] === null) continue;
    const value = finite(raw[key]);
    if (value === undefined || value < 0) throw new Error(`${key} is a number of seconds, 0 or more.`);
    fill[key] = round3(value);
  }
  for (const key of ["width", "height"] as const) {
    if (raw[key] === undefined || raw[key] === null) continue;
    const value = finite(raw[key]);
    if (value === undefined || value <= 0) throw new Error(`${key} is the clip's size in pixels.`);
    fill[key] = Math.round(value);
  }
  if (raw.position !== undefined && raw.position !== null) {
    const position = finite(raw.position);
    if (position === undefined || position < 0)
      throw new Error("position is how many fills sit above the video, 0 or more.");
    if (position >= 1) fill.position = Math.min(64, Math.round(position));
  }
  if (fill.duration !== undefined) {
    if (fill.start >= fill.duration && fill.duration > 0) throw new Error("start is past the end of the clip.");
    if (fill.frame !== undefined) fill.frame = Math.min(fill.frame, fill.duration);
  }
  return fill;
}

/** A plain copy, so a fill read from (or written to) the doc never shares objects with the caller. */
export function copyVideoFill(fill: VideoFill): VideoFill {
  return { ...fill };
}

/**
 * Where in the clip playback is after `seconds` of play: from the start time, at the fill's speed, wrapping back to
 * the start when it loops, else holding the last frame. Without a known duration it can only run on.
 */
export function videoTimeAt(fill: Pick<VideoFill, "start" | "speed" | "loop" | "duration">, seconds: number): number {
  const start = Math.max(0, fill.start || 0);
  const travelled = Math.max(0, seconds) * (fill.speed || 1);
  const duration = fill.duration;
  if (!duration || duration <= start) return round3(start + travelled);
  const span = duration - start;
  if (!fill.loop) return round3(Math.min(duration, start + travelled));
  return round3(start + (travelled % span));
}

/**
 * A copy of the clip any Chromium plays (VP9 WebM): the WebM made on upload, or the clip itself when it is WebM.
 * Undefined for an MP4 with no copy, which only browsers with H.264 play.
 */
export function playableClip(fill: VideoFill): string | undefined {
  if (fill.webm) return fill.webm;
  if (fill.type === "video/webm" || /\.webm(\?|#|$)/i.test(fill.src)) return fill.src;
  return undefined;
}

/** The moment pictures of the node show: the export frame, else none (they draw the poster). */
export function videoStillTime(fill: VideoFill): number | null {
  return fill.frame === undefined ? null : fill.frame;
}

/** "0:04.5", or "0:04" on whole seconds. */
export function formatVideoTime(seconds: number): string {
  const whole = Math.max(0, seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole - minutes * 60;
  const secs = Math.floor(rest);
  const tenths = Math.round((rest - secs) * 10);
  const base = `${minutes}:${String(tenths === 10 ? secs + 1 : secs).padStart(2, "0")}`;
  return tenths && tenths !== 10 ? `${base}.${tenths}` : base;
}

/** "1:05", "0:04.5", "4.5", "4.5s" to seconds; null when it can't be read. */
export function parseVideoTime(text: string): number | null {
  const value = text.trim().replace(/s$/i, "");
  if (!value) return null;
  const parts = value.split(":");
  if (parts.length > 2) return null;
  const numbers = parts.map((part) => Number(part));
  if (numbers.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const seconds = parts.length === 2 ? (numbers[0] as number) * 60 + (numbers[1] as number) : (numbers[0] as number);
  return round3(seconds);
}

/** The layer a video fill draws on: the node's padding box, under its children, rounded with it. */
export function videoLayerStyle(fill: Pick<VideoFill, "fit">): Styles {
  return {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    zIndex: "-1",
    borderRadius: "inherit",
    pointerEvents: "none",
    display: "block",
    objectFit: fill.fit,
  };
}

/** A short description for get_computed_styles and the inspector: "intro.mp4, 0:08, loops, muted". */
export function describeVideo(fill: VideoFill): string {
  const parts = [fill.name ?? "Video"];
  if (fill.duration) parts.push(formatVideoTime(fill.duration));
  if (fill.loop) parts.push("loops");
  if (fill.muted) parts.push("muted");
  if (fill.speed !== 1) parts.push(`${fill.speed}x`);
  return parts.join(", ");
}

/**
 * The fill as a React <video> element for copied code: the clip, its poster, how it plays, and a ref callback for
 * the speed and start time, which have no attributes. `src` is as given (callers make asset paths absolute).
 */
export function videoJsx(
  fill: VideoFill,
  indent = "",
  options: { className?: string; src?: string; poster?: string } = {},
): string {
  // Strings go in expression attributes: a JSX string attribute has no escapes.
  const props: string[] = [`src={${JSON.stringify(options.src ?? fill.src)}}`];
  const poster = options.poster ?? fill.poster;
  if (poster) props.push(`poster={${JSON.stringify(poster)}}`);
  if (fill.autoplay) props.push("autoPlay");
  if (fill.loop) props.push("loop");
  if (fill.muted) props.push("muted");
  props.push("playsInline");
  const setup: string[] = [];
  if (fill.speed !== 1) setup.push(`video.playbackRate = ${fill.speed};`);
  if (fill.start) setup.push(`video.currentTime = ${fill.start};`);
  if (setup.length) props.push(`ref={(video) => { if (video) { ${setup.join(" ")} } }}`);
  if (options.className) props.push(`className={${JSON.stringify(options.className)}}`);
  else
    props.push(
      `style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: ${JSON.stringify(fill.fit)}, zIndex: -1, borderRadius: "inherit" }}`,
    );
  return `${indent}<video\n${props.map((prop) => `${indent}  ${prop}`).join("\n")}\n${indent}/>`;
}

/**
 * Where a picture of `source` size lands in a `box` under object-fit, as canvas drawImage arguments: the part of the
 * source drawn (sx, sy, sw, sh) and where it goes (dx, dy, dw, dh). Cover crops the middle, contain letterboxes.
 */
export function videoFitRect(
  source: { width: number; height: number },
  box: { width: number; height: number },
  fit: VideoFit,
): { sx: number; sy: number; sw: number; sh: number; dx: number; dy: number; dw: number; dh: number } {
  const whole = { sx: 0, sy: 0, sw: source.width, sh: source.height };
  if (fit === "fill" || !source.width || !source.height)
    return { ...whole, dx: 0, dy: 0, dw: box.width, dh: box.height };
  const scale =
    fit === "cover"
      ? Math.max(box.width / source.width, box.height / source.height)
      : Math.min(box.width / source.width, box.height / source.height);
  if (fit === "contain") {
    const dw = source.width * scale;
    const dh = source.height * scale;
    return { ...whole, dx: (box.width - dw) / 2, dy: (box.height - dh) / 2, dw, dh };
  }
  const sw = box.width / scale;
  const sh = box.height / scale;
  return {
    sx: (source.width - sw) / 2,
    sy: (source.height - sh) / 2,
    sw,
    sh,
    dx: 0,
    dy: 0,
    dw: box.width,
    dh: box.height,
  };
}

/** The Tailwind classes the copied <video> takes. */
export function videoTailwindClasses(fill: Pick<VideoFill, "fit">): string {
  const fit = fill.fit === "fill" ? "object-fill" : fill.fit === "contain" ? "object-contain" : "object-cover";
  return `absolute inset-0 -z-10 size-full rounded-[inherit] ${fit}`;
}
