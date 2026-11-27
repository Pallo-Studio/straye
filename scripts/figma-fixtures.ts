// Builds the Figma clipboard fixtures in src/editor/figma/fixtures, by hand, from the documented format: there is
// no Figma here to copy from. Each is the HTML a copy in Figma puts on the clipboard (figmeta and figma spans), with
// a fig-kiwi archive of a kiwi Message encoded with fig.kiwi. Run: bun scripts/figma-fixtures.ts
//   card.html     a component (auto layout button with a text property), a component set with two variants, and
//                 a pricing card holding instances of both with overrides, text, a gradient, an ellipse, a vector,
//                 an image with its bytes and one without. Schema embedded, message zstd, as Figma writes today.
//   detached.html an instance whose main only came along on Figma's internal canvas, so it pastes detached.
//                 No schema in the archive and a raw deflate message, as older copies and Grida describe.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { deflateSync, zlibSync } from "fflate";
import { compileSchema, encodeBinarySchema, parseSchema } from "kiwi-schema";

const root = new URL("../src/editor/figma/", import.meta.url);
const schema = parseSchema(readFileSync(new URL("fig.kiwi", root), "utf8"));
const codec = compileSchema(schema) as unknown as { encodeMessage(message: unknown): Uint8Array };

type Node = Record<string, unknown>;
const guid = (localID: number) => ({ sessionID: 1, localID });
const at = (parent: number, position: string) => ({ guid: guid(parent), position });
const identity = (x = 0, y = 0) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });
const color = (hex: string, a = 1) => ({
  r: Number.parseInt(hex.slice(1, 3), 16) / 255,
  g: Number.parseInt(hex.slice(3, 5), 16) / 255,
  b: Number.parseInt(hex.slice(5, 7), 16) / 255,
  a,
});
const solid = (hex: string, opacity = 1) => ({
  type: "SOLID",
  color: color(hex),
  opacity,
  visible: true,
  blendMode: "NORMAL",
});
const font = (style: string) => ({ family: "Inter", style, postscript: "" });

/** Path commands as Figma stores them: a byte per command, then little-endian float32 coordinates. */
function commands(list: [number, ...number[]][]): Uint8Array {
  const size = list.reduce((total, [, ...args]) => total + 1 + args.length * 4, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let offset = 0;
  for (const [command, ...args] of list) {
    out[offset++] = command;
    for (const value of args) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
  }
  return out;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** An RGB PNG of `size` square pixels, each from `pixel(x, y)`. */
function png(size: number, pixel: (x: number, y: number) => [number, number, number]): Uint8Array {
  const rows = new Uint8Array(size * (1 + size * 3));
  for (let y = 0; y < size; y++) {
    rows[y * (1 + size * 3)] = 0;
    for (let x = 0; x < size; x++) rows.set(pixel(x, y), y * (1 + size * 3) + 1 + x * 3);
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  header.set([8, 2, 0, 0, 0], 8);
  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlibSync(rows)),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// A 48 px PNG: four quarters, blue, violet, amber and green.
const PNG = png(48, (x, y) =>
  x < 24 ? (y < 24 ? [41, 111, 240] : [151, 71, 255]) : y < 24 ? [245, 158, 11] : [16, 185, 129],
);

function archive(message: unknown, options: { schema: boolean; zstd: boolean }): Uint8Array {
  const data = codec.encodeMessage(message);
  const bun = (globalThis as unknown as { Bun: { zstdCompressSync(data: Uint8Array): Uint8Array } }).Bun;
  const body = options.zstd ? bun.zstdCompressSync(data) : deflateSync(data);
  const chunks = options.schema ? [deflateSync(encodeBinarySchema(schema)), body] : [body];
  const total = 12 + chunks.reduce((sum, chunk) => sum + 4 + chunk.length, 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode("fig-kiwi"), 0);
  view.setUint32(8, 15, true);
  let offset = 12;
  for (const chunk of chunks) {
    view.setUint32(offset, chunk.length, true);
    out.set(chunk, offset + 4);
    offset += 4 + chunk.length;
  }
  return out;
}

function clipboardHtml(bytes: Uint8Array, fileKey: string): string {
  const meta = btoa(JSON.stringify({ fileKey, pasteID: 1234, dataType: "scene" }));
  const buffer = Buffer.from(bytes).toString("base64");
  return `<meta charset="utf-8"><div><span data-metadata="<!--(figmeta)${meta}(/figmeta)-->"></span><span data-buffer="<!--(figma)${buffer}(/figma)-->"></span></div><span style="white-space:pre-wrap;"></span>`;
}

function message(nodeChanges: Node[], blobs: Uint8Array[]) {
  return {
    type: "NODE_CHANGES",
    sessionID: 0,
    ackID: 0,
    pasteID: 1234,
    pasteFileKey: "FigmaFixture",
    nodeChanges,
    blobs: blobs.map((bytes) => ({ bytes })),
  };
}

const base = [
  { guid: guid(0), type: "DOCUMENT", name: "Document" },
  { guid: guid(1), parentIndex: at(0, "!"), type: "CANVAS", name: "Page 1" },
  { guid: guid(2), parentIndex: at(0, "~"), type: "CANVAS", name: "Internal Only Canvas", internalOnly: true },
];

// ---- card.html ----

const LABEL_PROP = guid(900);
const button = [
  {
    guid: guid(10),
    parentIndex: at(1, "a"),
    type: "SYMBOL",
    name: "Button",
    description: "Primary action",
    size: { x: 120, y: 40 },
    transform: identity(600, 0),
    fillPaints: [solid("#296FF0")],
    cornerRadius: 8,
    stackMode: "HORIZONTAL",
    stackSpacing: 8,
    stackHorizontalPadding: 16,
    stackVerticalPadding: 10,
    stackPaddingRight: 16,
    stackPaddingBottom: 10,
    stackPrimarySizing: "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE",
    stackCounterSizing: "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE",
    stackPrimaryAlignItems: "CENTER",
    stackCounterAlignItems: "CENTER",
    componentPropDefs: [
      { id: LABEL_PROP, name: "Label#900:0", type: "TEXT", initialValue: { textValue: { characters: "Get started" } } },
    ],
  },
  {
    guid: guid(11),
    parentIndex: at(10, "a"),
    type: "TEXT",
    name: "Label",
    size: { x: 88, y: 20 },
    transform: identity(16, 10),
    fillPaints: [solid("#FFFFFF")],
    textData: { characters: "Get started" },
    fontName: font("Semi Bold"),
    fontSize: 14,
    lineHeight: { value: 20, units: "PIXELS" },
    textAutoResize: "WIDTH_AND_HEIGHT",
    componentPropRefs: [{ defID: LABEL_PROP, componentPropNodeField: "TEXT_DATA" }],
  },
];

const badges = [
  {
    guid: guid(20),
    parentIndex: at(1, "b"),
    type: "FRAME",
    name: "Badge",
    isStateGroup: true,
    size: { x: 200, y: 60 },
    transform: identity(600, 80),
    strokePaints: [solid("#9747FF")],
    strokeWeight: 1,
    strokeAlign: "INSIDE",
    dashPattern: [10, 5],
    cornerRadius: 5,
    stackMode: "HORIZONTAL",
    stackSpacing: 12,
    stackHorizontalPadding: 12,
    stackVerticalPadding: 12,
    stackCounterAlignItems: "CENTER",
  },
  {
    guid: guid(21),
    parentIndex: at(20, "a"),
    type: "SYMBOL",
    name: "Size=Small",
    size: { x: 60, y: 24 },
    transform: identity(12, 18),
    fillPaints: [solid("#E8F0FE")],
    cornerRadius: 12,
    stackMode: "HORIZONTAL",
    stackHorizontalPadding: 8,
    stackVerticalPadding: 4,
  },
  {
    guid: guid(22),
    parentIndex: at(21, "a"),
    type: "TEXT",
    name: "Text",
    size: { x: 44, y: 16 },
    transform: identity(8, 4),
    fillPaints: [solid("#1A56DB")],
    textData: { characters: "New" },
    fontName: font("Medium"),
    fontSize: 12,
    textAutoResize: "WIDTH_AND_HEIGHT",
  },
  {
    guid: guid(23),
    parentIndex: at(20, "b"),
    type: "SYMBOL",
    name: "Size=Large",
    size: { x: 90, y: 32 },
    transform: identity(84, 14),
    fillPaints: [solid("#1A56DB")],
    cornerRadius: 16,
    stackMode: "HORIZONTAL",
    stackHorizontalPadding: 12,
    stackVerticalPadding: 6,
  },
  {
    guid: guid(24),
    parentIndex: at(23, "a"),
    type: "TEXT",
    name: "Text",
    size: { x: 66, y: 20 },
    transform: identity(12, 6),
    fillPaints: [solid("#FFFFFF")],
    textData: { characters: "New" },
    fontName: font("Bold"),
    fontSize: 14,
    textAutoResize: "WIDTH_AND_HEIGHT",
  },
];

const IMAGE_HASH = Uint8Array.from({ length: 20 }, (_, i) => i + 1);
const MISSING_HASH = Uint8Array.from({ length: 20 }, (_, i) => 200 - i);
const card = [
  {
    guid: guid(30),
    parentIndex: at(1, "c"),
    type: "FRAME",
    name: "Pricing card",
    size: { x: 320, y: 420 },
    transform: identity(0, 0),
    fillPaints: [solid("#FFFFFF")],
    strokePaints: [solid("#E5E7EB")],
    strokeWeight: 1,
    strokeAlign: "INSIDE",
    cornerRadius: 16,
    effects: [
      {
        type: "DROP_SHADOW",
        color: color("#000000", 0.08),
        offset: { x: 0, y: 8 },
        radius: 24,
        spread: 0,
        visible: true,
        blendMode: "NORMAL",
      },
    ],
    stackMode: "VERTICAL",
    stackSpacing: 12,
    stackHorizontalPadding: 24,
    stackVerticalPadding: 24,
    stackPaddingRight: 24,
    stackPaddingBottom: 24,
    stackPrimarySizing: "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE",
    stackCounterSizing: "FIXED",
  },
  {
    guid: guid(31),
    parentIndex: at(30, "a"),
    type: "TEXT",
    name: "Plan",
    size: { x: 272, y: 17 },
    transform: identity(24, 24),
    fillPaints: [solid("#6B7280")],
    textData: { characters: "Pro plan" },
    fontName: font("Semi Bold"),
    fontSize: 13,
    letterSpacing: { value: 8, units: "PERCENT" },
    lineHeight: { value: 130, units: "PERCENT" },
    textCase: "UPPER",
    textAutoResize: "HEIGHT",
    stackChildAlignSelf: "STRETCH",
  },
  {
    guid: guid(32),
    parentIndex: at(30, "b"),
    type: "TEXT",
    name: "Price",
    size: { x: 90, y: 48 },
    transform: identity(24, 53),
    fillPaints: [solid("#111827")],
    textData: { characters: "$24" },
    fontName: font("Bold"),
    fontSize: 40,
    textAutoResize: "WIDTH_AND_HEIGHT",
  },
  {
    guid: guid(33),
    parentIndex: at(30, "c"),
    type: "ROUNDED_RECTANGLE",
    name: "Banner",
    size: { x: 272, y: 80 },
    transform: identity(24, 113),
    cornerRadius: 12,
    stackChildAlignSelf: "STRETCH",
    fillPaints: [
      {
        type: "GRADIENT_LINEAR",
        opacity: 1,
        visible: true,
        blendMode: "NORMAL",
        stops: [
          { color: color("#296FF0"), position: 0 },
          { color: color("#9747FF"), position: 1 },
        ],
        transform: identity(0, 0),
      },
    ],
  },
  {
    guid: guid(34),
    parentIndex: at(30, "d"),
    type: "FRAME",
    name: "Row",
    size: { x: 272, y: 48 },
    transform: identity(24, 205),
    stackMode: "HORIZONTAL",
    stackSpacing: 8,
    stackCounterAlignItems: "CENTER",
    stackPrimaryAlignItems: "SPACE_BETWEEN",
    stackPrimarySizing: "FIXED",
    stackCounterSizing: "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE",
    stackChildAlignSelf: "STRETCH",
    frameMaskDisabled: true,
  },
  {
    guid: guid(35),
    parentIndex: at(34, "a"),
    type: "ELLIPSE",
    name: "Avatar",
    size: { x: 48, y: 48 },
    transform: identity(0, 0),
    fillPaints: [
      {
        type: "IMAGE",
        opacity: 1,
        visible: true,
        blendMode: "NORMAL",
        image: { hash: IMAGE_HASH, name: "avatar", dataBlob: 1 },
        imageScaleMode: "FILL",
      },
    ],
  },
  {
    guid: guid(36),
    parentIndex: at(34, "b"),
    type: "VECTOR",
    name: "Star",
    size: { x: 24, y: 24 },
    transform: identity(56, 12),
    fillPaints: [solid("#F59E0B")],
    fillGeometry: [{ windingRule: "NONZERO", commandsBlob: 0, styleID: 0 }],
  },
  {
    guid: guid(37),
    parentIndex: at(34, "c"),
    type: "RECTANGLE",
    name: "Photo",
    size: { x: 64, y: 40 },
    transform: identity(88, 4),
    stackChildPrimaryGrow: 1,
    fillPaints: [
      {
        type: "IMAGE",
        opacity: 1,
        visible: true,
        blendMode: "NORMAL",
        image: { hash: MISSING_HASH, name: "photo" },
        imageScaleMode: "FIT",
        // Thumbhash of a mid green, so the placeholder has its colour.
        thumbHash: Uint8Array.from([0x5b, 0x68, 0x01, 0x0b, 0x80, 0x00, 0x00]),
      },
    ],
  },
  {
    guid: guid(38),
    parentIndex: at(30, "e"),
    type: "INSTANCE",
    name: "Button",
    size: { x: 120, y: 40 },
    transform: identity(24, 265),
    fillPaints: [solid("#296FF0")],
    cornerRadius: 8,
    stackMode: "HORIZONTAL",
    stackSpacing: 8,
    stackHorizontalPadding: 16,
    stackVerticalPadding: 10,
    stackPaddingRight: 16,
    stackPaddingBottom: 10,
    stackPrimarySizing: "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE",
    stackCounterSizing: "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE",
    stackPrimaryAlignItems: "CENTER",
    stackCounterAlignItems: "CENTER",
    symbolData: {
      symbolID: guid(10),
      symbolOverrides: [{ guidPath: { guids: [guid(11)] }, fillPaints: [solid("#FFE082")] }],
    },
    componentPropAssignments: [{ defID: LABEL_PROP, value: { textValue: { characters: "Buy now" } } }],
  },
  {
    guid: guid(39),
    parentIndex: at(30, "f"),
    type: "INSTANCE",
    name: "Badge",
    size: { x: 90, y: 32 },
    transform: identity(24, 317),
    fillPaints: [solid("#1A56DB")],
    cornerRadius: 16,
    stackMode: "HORIZONTAL",
    stackHorizontalPadding: 12,
    stackVerticalPadding: 6,
    symbolData: { symbolID: guid(23), symbolOverrides: [] },
  },
];

const star = commands([
  [1, 12, 0],
  [2, 15, 8],
  [2, 24, 9],
  [2, 17, 15],
  [2, 19, 24],
  [2, 12, 19],
  [2, 5, 24],
  [2, 7, 15],
  [2, 0, 9],
  [2, 9, 8],
  [0],
]);

// ---- detached.html ----

const chip = [
  {
    guid: guid(50),
    parentIndex: at(2, "a"),
    type: "SYMBOL",
    name: "Chip",
    size: { x: 80, y: 28 },
    transform: identity(0, 0),
    fillPaints: [solid("#F3F4F6")],
    cornerRadius: 14,
    stackMode: "HORIZONTAL",
    stackHorizontalPadding: 12,
    stackVerticalPadding: 6,
    stackCounterAlignItems: "CENTER",
  },
  {
    guid: guid(51),
    parentIndex: at(50, "a"),
    type: "TEXT",
    name: "Label",
    size: { x: 56, y: 16 },
    transform: identity(12, 6),
    fillPaints: [solid("#374151")],
    textData: { characters: "Design" },
    fontName: font("Regular"),
    fontSize: 12,
    textAutoResize: "WIDTH_AND_HEIGHT",
  },
  {
    guid: guid(60),
    parentIndex: at(1, "a"),
    type: "INSTANCE",
    name: "Chip",
    size: { x: 80, y: 28 },
    transform: { m00: 0.9659, m01: -0.2588, m02: 40, m10: 0.2588, m11: 0.9659, m12: 40 },
    fillPaints: [solid("#F3F4F6")],
    cornerRadius: 14,
    stackMode: "HORIZONTAL",
    stackHorizontalPadding: 12,
    stackVerticalPadding: 6,
    stackCounterAlignItems: "CENTER",
    symbolData: {
      symbolID: guid(50),
      symbolOverrides: [{ guidPath: { guids: [guid(51)] }, textData: { characters: "Research" } }],
    },
  },
];

// ---- rich-text.html ----
// A frame holding one text with character style overrides, as Figma stores them: each character's style id in
// characterStyleIDs (0 is the layer's own), the overrides in styleOverrideTable by styleID, a link among them.

const paragraph = "We build fast sites in your colours. Meet the team. Our story. Jobs.";
const ids = Array.from(paragraph, (_, i) => {
  if (i >= 9 && i < 13) return 1; // "fast"
  if (i >= 23 && i < 35) return 2; // "your colours"
  if (i >= 37 && i < 50) return 3; // "Meet the team"
  if (i >= 52 && i < 61) return 4; // "Our story", a link to the Story frame pasted along
  if (i >= 63 && i < 67) return 5; // "Jobs", a link to a layer that wasn't copied
  return 0;
});
const rich = [
  {
    guid: guid(70),
    parentIndex: at(1, "d"),
    type: "FRAME",
    name: "Intro card",
    size: { x: 480, y: 160 },
    transform: identity(0, 600),
    fillPaints: [solid("#FFFFFF")],
    stackMode: "VERTICAL",
    stackHorizontalPadding: 32,
    stackVerticalPadding: 32,
    stackPaddingRight: 32,
    stackPaddingBottom: 32,
  },
  {
    guid: guid(71),
    parentIndex: at(70, "a"),
    type: "TEXT",
    name: "Intro",
    size: { x: 416, y: 60 },
    transform: identity(32, 32),
    fillPaints: [solid("#444444")],
    textData: {
      characters: paragraph,
      characterStyleIDs: ids,
      styleOverrideTable: [
        { styleID: 1, fontName: font("Bold") },
        { styleID: 2, fontName: font("Italic"), fillPaints: [solid("#296FF0")] },
        {
          styleID: 3,
          textDecoration: "UNDERLINE",
          hyperlink: { url: "https://straye.dev/team", openInNewTab: true },
        },
        { styleID: 4, textDecoration: "UNDERLINE", hyperlink: { guid: guid(72) } },
        { styleID: 5, textDecoration: "UNDERLINE", hyperlink: { guid: guid(999) } },
      ],
    },
    fontName: font("Regular"),
    fontSize: 20,
    lineHeight: { value: 30, units: "PIXELS" },
    textAutoResize: "HEIGHT",
    stackChildAlignSelf: "STRETCH",
  },
  {
    guid: guid(72),
    parentIndex: at(1, "e"),
    type: "FRAME",
    name: "Story",
    size: { x: 480, y: 160 },
    transform: identity(560, 600),
    fillPaints: [solid("#F5F8FE")],
  },
];

mkdirSync(new URL("fixtures/", root), { recursive: true });
writeFileSync(
  new URL("fixtures/rich-text.html", root),
  clipboardHtml(archive(message([...base, ...rich], []), { schema: true, zstd: true }), "FigmaFixture"),
);
writeFileSync(
  new URL("fixtures/card.html", root),
  clipboardHtml(
    archive(message([...base, ...button, ...badges, ...card], [star, PNG]), { schema: true, zstd: true }),
    "FigmaFixture",
  ),
);
writeFileSync(
  new URL("fixtures/detached.html", root),
  clipboardHtml(archive(message([...base, ...chip], []), { schema: false, zstd: false }), "FigmaFixture"),
);
console.log("Wrote card.html and detached.html");
