import type { ExportSetting } from "@straye/doc";

// Export sizes: a multiplier ("0.5x" to "4x"), a width or height in pixels ("512w", "512h"), or a
// resolution by the shortest side ("720p" to "2160p"). Pure, so tests cover them.

export const SIZE_PRESETS = ["0.5x", "1x", "2x", "3x", "4x", "512w", "512h", "720p", "1080p", "1440p", "2160p"];

export const DEFAULT_EXPORT: ExportSetting = { scale: "2x", format: "png" };

/** The scale a size asks for, for a layer of this width and height. Unreadable sizes export at 1x. */
export function exportScale(size: string, width: number, height: number): number {
  const match = /^(\d*\.?\d+)\s*(x|w|h|p)$/i.exec(size.trim());
  if (!match?.[1] || !match[2]) return 1;
  const n = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit === "x") return n;
  const side = unit === "w" ? width : unit === "h" ? height : Math.min(width, height);
  return side > 0 ? n / side : 1;
}

/** Video encoders take frames up to this long on a side (H.264 level 5.1 and most hardware encoders). */
export const VIDEO_MAX_SIDE = 3840;

/**
 * A video's frame size for a layer: the export size's scale, held to VIDEO_MAX_SIDE, rounded to even pixels (4:2:0
 * video needs both sides even). `ratio` is the scale actually drawn at.
 */
export function videoSize(size: string, width: number, height: number) {
  let ratio = exportScale(size, width, height);
  const longest = Math.max(width, height) * ratio;
  if (longest > VIDEO_MAX_SIDE) ratio *= VIDEO_MAX_SIDE / longest;
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  return { width: even(width * ratio), height: even(height * ratio), ratio };
}

/** Video duration bounds (1 to 300 seconds) and frame rate cap (60). */
export function videoFrames(duration: number, fps: number): number {
  const seconds = Math.min(300, Math.max(1, duration));
  const rate = Math.min(60, Math.max(1, Math.round(fps)));
  return Math.round(seconds * rate);
}

/** "0:05" from seconds, and back ("5", "0:05", "1:30"); null when it isn't a duration. */
export function formatDuration(seconds: number): string {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export function parseDuration(text: string): number | null {
  const match = /^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*s?\s*$/.exec(text);
  if (!match?.[2]) return null;
  const seconds = Number(match[1] ?? 0) * 60 + Number(match[2]);
  return seconds > 0 ? Math.min(300, seconds) : null;
}

/** A typed size, tidied ("2" is "2x", "512 w" is "512w"), or null when it isn't one. */
export function cleanSize(text: string): string | null {
  const match = /^(\d*\.?\d+)\s*(x|w|h|p)?$/i.exec(text.trim());
  if (!match?.[1]) return null;
  const n = Number(match[1]);
  if (!(n > 0)) return null;
  return `${n}${(match[2] ?? "x").toLowerCase()}`;
}

/** The suffix a setting gets unless one is set: its size ("@2x"), nothing at 1x or for vectors. */
export function autoSuffix(setting: ExportSetting): string {
  const vector = setting.format === "svg" || setting.format === "pdf";
  return vector || setting.scale === "1x" ? "" : `@${setting.scale}`;
}

/** The file name for one setting: the layer's name, its suffix (made from the size unless set), the extension. */
export function exportFileName(name: string, setting: ExportSetting): string {
  const base = name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Export";
  return `${base}${setting.suffix ?? autoSuffix(setting)}.${setting.format}`;
}
