// How big a placed or pasted image lands: its own size, scaled down (never up, and keeping its shape) to fit the
// frame it goes into. Pure, so tests cover it.

export type Size = { width: number; height: number };

/** `size` scaled to fit inside `box`; a box side left out doesn't limit that side. */
export function fitWithin(size: Size, box: { width?: number; height?: number }): Size {
  const limits = [1];
  if (box.width !== undefined && box.width > 0) limits.push(box.width / size.width);
  if (box.height !== undefined && box.height > 0) limits.push(box.height / size.height);
  const scale = Math.min(...limits);
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) };
}
