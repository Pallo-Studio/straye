// WOFF2 to plain SFNT (TrueType) bytes, from what fontkit (MIT) has already decoded. fontkit draws a variable font's
// glyphs only from a TrueType glyf table: a WOFF2 file keeps glyf transformed, which fontkit decodes to points and
// then can't vary (its getVariation reopens the bytes as TrueType and fails). Writing the decoded glyphs back as a
// glyf and loca table, beside the file's other tables, gives a font fontkit varies like any TrueType one.

type Point = { x: number; y: number; onCurve: boolean; endContour: boolean };
type Component = {
  glyphID: number;
  dx: number;
  dy: number;
  scaleX: number;
  scaleY: number;
  scale01: number;
  scale10: number;
};
type DecodedGlyph = { numberOfContours?: number; points?: Point[]; components?: Component[] };
type Entry = { tag: string; offset: number; length: number; transformed: boolean };

/** What this reads off fontkit's WOFF2Font (internal fields, stable across fontkit 2.x). */
export type Woff2Font = {
  type: string;
  directory: { tables: Record<string, Entry> };
  stream: { buffer: Uint8Array };
  _decompress(): void;
  _transformGlyfTable(): void;
  _transformedGlyphs?: DecodedGlyph[];
};

class Writer {
  bytes: number[] = [];
  u8(n: number) {
    this.bytes.push(n & 0xff);
  }
  u16(n: number) {
    this.u8(n >> 8);
    this.u8(n);
  }
  i16(n: number) {
    this.u16(Math.round(n) & 0xffff);
  }
  u32(n: number) {
    this.u16(n >>> 16);
    this.u16(n);
  }
  f2dot14(n: number) {
    this.i16(Math.round(n * 16384));
  }
  pad() {
    while (this.bytes.length % 4) this.u8(0);
  }
}

function bbox(points: { x: number; y: number }[]) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { xMin: Math.min(...xs), yMin: Math.min(...ys), xMax: Math.max(...xs), yMax: Math.max(...ys) };
}

/** One glyph in TrueType glyf format: points as full 16-bit coordinates, no instructions (outlines only). */
function encodeGlyph(glyph: DecodedGlyph, boxes: ReturnType<typeof bbox>[]): number[] {
  const out = new Writer();
  if (glyph.points?.length) {
    const points = glyph.points;
    const box = bbox(points);
    const ends: number[] = [];
    points.forEach((point, i) => {
      if (point.endContour) ends.push(i);
    });
    out.i16(ends.length);
    out.i16(box.xMin);
    out.i16(box.yMin);
    out.i16(box.xMax);
    out.i16(box.yMax);
    for (const end of ends) out.u16(end);
    out.u16(0);
    for (const point of points) out.u8(point.onCurve ? 1 : 0);
    let x = 0;
    for (const point of points) {
      out.i16(point.x - x);
      x = point.x;
    }
    let y = 0;
    for (const point of points) {
      out.i16(point.y - y);
      y = point.y;
    }
    return out.bytes;
  }
  if (glyph.components?.length) {
    const corners = glyph.components.flatMap((component) => {
      const box = boxes[component.glyphID];
      return box
        ? [
            { x: box.xMin + component.dx, y: box.yMin + component.dy },
            { x: box.xMax + component.dx, y: box.yMax + component.dy },
          ]
        : [{ x: component.dx, y: component.dy }];
    });
    const box = bbox(corners);
    out.i16(-1);
    out.i16(box.xMin);
    out.i16(box.yMin);
    out.i16(box.xMax);
    out.i16(box.yMax);
    glyph.components.forEach((component, i) => {
      const twoByTwo = component.scale01 !== 0 || component.scale10 !== 0;
      const xy = !twoByTwo && component.scaleX !== component.scaleY;
      const uniform = !twoByTwo && !xy && component.scaleX !== 1;
      // Words for the offsets, offsets as x and y values, more to come, and the scale the component has.
      let flags = 0x0001 | 0x0002;
      if (i < (glyph.components?.length ?? 0) - 1) flags |= 0x0020;
      if (uniform) flags |= 0x0008;
      if (xy) flags |= 0x0040;
      if (twoByTwo) flags |= 0x0080;
      out.u16(flags);
      out.u16(component.glyphID);
      out.i16(component.dx);
      out.i16(component.dy);
      if (uniform) out.f2dot14(component.scaleX);
      if (xy) {
        out.f2dot14(component.scaleX);
        out.f2dot14(component.scaleY);
      }
      if (twoByTwo) {
        out.f2dot14(component.scaleX);
        out.f2dot14(component.scale01);
        out.f2dot14(component.scale10);
        out.f2dot14(component.scaleY);
      }
    });
    return out.bytes;
  }
  return [];
}

/** The SFNT bytes of a WOFF2 font fontkit opened, or null when it holds a transform this can't undo. */
export function woff2ToSfnt(font: Woff2Font): Uint8Array | null {
  if (font.type !== "WOFF2") return null;
  font._decompress();
  const entries = Object.values(font.directory.tables);
  if (entries.some((entry) => entry.transformed && entry.tag !== "glyf" && entry.tag !== "loca")) return null;
  const data = font.stream.buffer;
  const tables = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if ((entry.tag === "glyf" || entry.tag === "loca") && entry.transformed) continue;
    tables.set(entry.tag, data.slice(entry.offset, entry.offset + entry.length));
  }
  const glyf = font.directory.tables.glyf;
  if (glyf?.transformed) {
    if (!font._transformedGlyphs) font._transformGlyfTable();
    const glyphs = font._transformedGlyphs ?? [];
    const boxes = glyphs.map((glyph) =>
      glyph.points?.length ? bbox(glyph.points) : { xMin: 0, yMin: 0, xMax: 0, yMax: 0 },
    );
    const body = new Writer();
    const loca = new Writer();
    for (const glyph of glyphs) {
      loca.u32(body.bytes.length);
      body.bytes.push(...encodeGlyph(glyph, boxes));
      body.pad();
    }
    loca.u32(body.bytes.length);
    tables.set("glyf", Uint8Array.from(body.bytes));
    tables.set("loca", Uint8Array.from(loca.bytes));
    // The rebuilt loca is the long format.
    const head = tables.get("head");
    if (head && head.length >= 52) {
      head[50] = 0;
      head[51] = 1;
    }
  }
  const tags = [...tables.keys()].sort();
  const out = new Writer();
  out.u32(tables.has("CFF ") ? 0x4f54544f : 0x00010000);
  out.u16(tags.length);
  const power = 2 ** Math.floor(Math.log2(tags.length));
  out.u16(power * 16);
  out.u16(Math.log2(power));
  out.u16(tags.length * 16 - power * 16);
  let offset = 12 + tags.length * 16;
  const placed: { tag: string; offset: number }[] = [];
  for (const tag of tags) {
    const length = (tables.get(tag) as Uint8Array).length;
    placed.push({ tag, offset });
    offset += Math.ceil(length / 4) * 4;
  }
  for (const { tag, offset: at } of placed) {
    for (let i = 0; i < 4; i++) out.u8(tag.charCodeAt(i) || 32);
    out.u32(0);
    out.u32(at);
    out.u32((tables.get(tag) as Uint8Array).length);
  }
  const bytes = new Uint8Array(offset);
  bytes.set(out.bytes, 0);
  for (const { tag, offset: at } of placed) bytes.set(tables.get(tag) as Uint8Array, at);
  return bytes;
}
