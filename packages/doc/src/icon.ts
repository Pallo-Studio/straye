import type { NodeData, NodeSpec } from "./types";

// Icons from the built-in library (src/lib/icons) land as plain SVG nodes, editable like any other, that remember
// where they came from: the set, the icon and the size and stroke they were inserted with, plus a hash of the markup
// as inserted. While the markup still hashes the same, the icon is unmodified, and copied code uses the icon
// package's React component instead of the raw SVG. Colour is the node's CSS `color` (a token or a literal), which
// the markup's currentColor follows, so recolouring never modifies the icon.

export const ICON_SETS = {
  lucide: { label: "Lucide", package: "lucide-react", license: "ISC", strokeWidth: 2 },
  hugeicons: { label: "Hugeicons", package: "@hugeicons/react", license: "MIT", strokeWidth: 1.5 },
} as const;

export type IconSetId = keyof typeof ICON_SETS;
export const ICON_SET_IDS = Object.keys(ICON_SETS) as IconSetId[];

export const isIconSet = (value: unknown): value is IconSetId => typeof value === "string" && value in ICON_SETS;

/** Where an inserted icon came from. `component` is its React component's export name. */
export type IconRef = {
  set: IconSetId;
  name: string;
  component: string;
  size: number;
  strokeWidth: number;
  /** markupHash of the SVG as inserted. */
  hash: string;
};

/** FNV-1a over the markup, as 8 hex digits: cheap, stable, and enough to tell an edited icon from the original. */
export function markupHash(markup: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < markup.length; i++) {
    hash ^= markup.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** An icon's inner markup (from the set's data) as a whole SVG at a size and stroke width, drawn in currentColor. */
export function iconSvg(body: string, options: { size: number; strokeWidth: number }): string {
  const size = Math.round(options.size * 100) / 100;
  const stroke = Math.round(options.strokeWidth * 100) / 100;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

/**
 * The spec an icon inserts as: an SVG node sized to the icon, coloured through CSS `color` (a token reference like
 * var(--color-accent), or a literal), carrying where it came from.
 */
export function iconSpec(input: {
  set: IconSetId;
  name: string;
  component: string;
  body: string;
  size?: number;
  strokeWidth?: number;
  color?: string;
}): NodeSpec {
  const size = clamp(input.size ?? 24, 8, 512);
  const strokeWidth = clamp(input.strokeWidth ?? ICON_SETS[input.set].strokeWidth, 0.25, 4);
  const svg = iconSvg(input.body, { size, strokeWidth });
  const styles: Record<string, string | number> = { width: size, height: size, flexShrink: 0 };
  if (input.color && input.color !== "currentColor") styles.color = input.color;
  return {
    type: "svg",
    name: input.name,
    svg,
    styles,
    icon: { set: input.set, name: input.name, component: input.component, size, strokeWidth, hash: markupHash(svg) },
  };
}

function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}

/** The icon a node still is, unchanged since it was inserted, or null (no icon, or its markup was edited). */
export function unmodifiedIcon(node: Pick<NodeData, "type" | "svg" | "icon">): IconRef | null {
  if (node.type !== "svg" || !node.icon || !node.svg) return null;
  return markupHash(node.svg) === node.icon.hash ? node.icon : null;
}

/** A plain copy, so a ref read from (or written to) the doc never shares objects with the caller. */
export function copyIconRef(icon: IconRef): IconRef {
  return { ...icon };
}

export function isIconRef(value: unknown): value is IconRef {
  if (!value || typeof value !== "object") return false;
  const ref = value as Record<string, unknown>;
  return (
    isIconSet(ref.set) &&
    typeof ref.name === "string" &&
    typeof ref.component === "string" &&
    typeof ref.size === "number" &&
    typeof ref.strokeWidth === "number" &&
    typeof ref.hash === "string"
  );
}

/**
 * An unmodified icon as its package's React component, for copied code. Size follows the node's box when it was
 * resized as a whole (a square box), colour its CSS `color`.
 */
export function iconJsx(
  icon: IconRef,
  styles: Record<string, string>,
  indent = "",
  extra: { className?: string } = {},
): string {
  const width = Number.parseFloat(styles.width ?? "");
  const height = Number.parseFloat(styles.height ?? "");
  const size = Number.isFinite(width) && width === height ? width : icon.size;
  const props: string[] = [];
  if (icon.set === "hugeicons") props.push(`icon={${icon.component}}`);
  props.push(`size={${size}}`);
  if (icon.strokeWidth !== ICON_SETS[icon.set].strokeWidth) props.push(`strokeWidth={${icon.strokeWidth}}`);
  const color = styles.color;
  if (color && color !== "currentColor") props.push(`color=${JSON.stringify(color)}`);
  if (extra.className) props.push(`className=${JSON.stringify(extra.className)}`);
  const tag = icon.set === "hugeicons" ? "HugeiconsIcon" : icon.component;
  return `${indent}<${tag} ${props.join(" ")} />`;
}

/** The import lines the icons in some code need, one per package. */
export function iconImports(icons: IconRef[]): string {
  const lines: string[] = [];
  const lucide = [...new Set(icons.filter((icon) => icon.set === "lucide").map((icon) => icon.component))].sort();
  if (lucide.length) lines.push(`import { ${lucide.join(", ")} } from "lucide-react";`);
  const huge = [...new Set(icons.filter((icon) => icon.set === "hugeicons").map((icon) => icon.component))].sort();
  if (huge.length) {
    lines.push(`import { HugeiconsIcon } from "@hugeicons/react";`);
    lines.push(`import { ${huge.join(", ")} } from "@hugeicons/core-free-icons";`);
  }
  return lines.join("\n");
}
