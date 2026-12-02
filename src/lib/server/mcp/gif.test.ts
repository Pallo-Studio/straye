import { describe, expect, it } from "vitest";
import { createGifEncoder } from "./gif";

// The GIF video export's encoder (gif.ts), read back with a small decoder written here from the GIF89a spec: the
// header, the loop extension, one image per frame with its delay, and every pixel within a palette step of what was
// drawn.

type Decoded = {
  width: number;
  height: number;
  loops: number | null;
  frames: { delay: number; pixels: Uint8Array }[];
};

function decode(bytes: Uint8Array): Decoded {
  let at = 0;
  const u8 = () => bytes[at++] as number;
  const u16 = () => u8() | (u8() << 8);
  const header = String.fromCharCode(...bytes.slice(0, 6));
  if (header !== "GIF89a") throw new Error(`bad header ${header}`);
  at = 6;
  const width = u16();
  const height = u16();
  const packed = u8();
  at += 2;
  if (packed & 0x80) at += 3 * (1 << ((packed & 7) + 1));
  let loops: number | null = null;
  let delay = 0;
  const frames: Decoded["frames"] = [];
  for (;;) {
    const block = u8();
    if (block === 0x3b) break;
    if (block === 0x21) {
      const label = u8();
      if (label === 0xf9) {
        u8();
        u8();
        delay = u16();
        u8();
        u8();
      } else if (label === 0xff) {
        const size = u8();
        const app = String.fromCharCode(...bytes.slice(at, at + size));
        at += size;
        if (app === "NETSCAPE2.0") {
          u8();
          u8();
          loops = u16();
        }
        for (let sub = u8(); sub; sub = u8()) at += sub;
      } else for (let sub = u8(); sub; sub = u8()) at += sub;
      continue;
    }
    if (block !== 0x2c) throw new Error(`unknown block ${block.toString(16)} at ${at - 1}`);
    at += 4;
    const w = u16();
    const h = u16();
    const flags = u8();
    const palette = flags & 0x80 ? bytes.slice(at, at + 3 * (1 << ((flags & 7) + 1))) : new Uint8Array();
    at += palette.length;
    const minCodeSize = u8();
    const data: number[] = [];
    for (let sub = u8(); sub; sub = u8()) {
      for (let i = 0; i < sub; i++) data.push(u8());
    }
    // LZW decode.
    const clear = 1 << minCodeSize;
    const end = clear + 1;
    let size = minCodeSize + 1;
    let dict: number[][] = [];
    const reset = () => {
      dict = [];
      for (let i = 0; i < clear; i++) dict[i] = [i];
      dict[clear] = [];
      dict[end] = [];
      size = minCodeSize + 1;
    };
    reset();
    const indices: number[] = [];
    let bit = 0;
    let previous: number[] | null = null;
    while (bit + size <= data.length * 8) {
      let code = 0;
      for (let i = 0; i < size; i++, bit++) code |= (((data[bit >> 3] as number) >> (bit & 7)) & 1) << i;
      if (code === clear) {
        reset();
        previous = null;
        continue;
      }
      if (code === end) break;
      let entry: number[];
      if (code < dict.length) entry = dict[code] as number[];
      else if (previous) entry = [...previous, previous[0] as number];
      else throw new Error("bad code");
      indices.push(...entry);
      if (previous && dict.length < 4096) dict.push([...previous, entry[0] as number]);
      if (dict.length === 1 << size && size < 12) size++;
      previous = entry;
    }
    expect(indices.length).toBe(w * h);
    const pixels = new Uint8Array(w * h * 3);
    indices.forEach((index, p) => {
      pixels[p * 3] = palette[index * 3] as number;
      pixels[p * 3 + 1] = palette[index * 3 + 1] as number;
      pixels[p * 3 + 2] = palette[index * 3 + 2] as number;
    });
    frames.push({ delay, pixels });
  }
  return { width, height, loops, frames };
}

/** A frame: a square of `color` at `x` over white, like a box sliding across. */
function frame(width: number, height: number, x: number, color: [number, number, number]): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let py = 0; py < height; py++)
    for (let px = 0; px < width; px++) {
      const inside = px >= x && px < x + 10 && py >= 5 && py < 15;
      const i = (py * width + px) * 4;
      const [r, g, b] = inside ? color : [255, 255, 255];
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = 255;
    }
  return rgba;
}

describe("the GIF encoder", () => {
  it("writes a looping GIF89a with one image per frame, delays that keep the frame rate, and the pixels drawn", () => {
    const encoder = createGifEncoder(40, 20, 30);
    const drawn = [0, 10, 20, 30].map((x, i) => frame(40, 20, x, [41 + i * 40, 111, 240]));
    for (const rgba of drawn) encoder.addFrame(rgba);
    const gif = encoder.finish();
    expect(String.fromCharCode(...gif.slice(0, 6))).toBe("GIF89a");
    expect(gif[gif.length - 1]).toBe(0x3b);
    const decoded = decode(gif);
    expect(decoded.width).toBe(40);
    expect(decoded.height).toBe(20);
    expect(decoded.loops).toBe(0);
    expect(decoded.frames).toHaveLength(4);
    // 30 fps in hundredths: 3, 4, 3, 3 add up to 13, the 100 * 4 / 30 a clip of four frames lasts.
    expect(decoded.frames.map((f) => f.delay)).toEqual([3, 4, 3, 3]);
    for (const [i, { pixels }] of decoded.frames.entries()) {
      const source = drawn[i] as Uint8ClampedArray;
      for (let p = 0; p < 40 * 20; p++)
        for (let c = 0; c < 3; c++)
          expect(Math.abs((pixels[p * 3 + c] as number) - (source[p * 4 + c] as number))).toBeLessThanOrEqual(8);
    }
    // The frames really differ: the box moved.
    expect(decoded.frames[0]?.pixels).not.toEqual(decoded.frames[1]?.pixels);
  });

  it("keeps a picture with more than 256 colours close, and long data past the 4096-code table reset", () => {
    const width = 128;
    const height = 96;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let p = 0; p < width * height; p++) {
      rgba[p * 4] = (p * 7) % 256;
      rgba[p * 4 + 1] = (p * 13) % 256;
      rgba[p * 4 + 2] = (p >> 5) % 256;
      rgba[p * 4 + 3] = 255;
    }
    const encoder = createGifEncoder(width, height, 10);
    encoder.addFrame(rgba);
    const decoded = decode(encoder.finish());
    expect(decoded.frames).toHaveLength(1);
    expect(decoded.frames[0]?.delay).toBe(10);
    let error = 0;
    const pixels = decoded.frames[0]?.pixels as Uint8Array;
    for (let p = 0; p < width * height; p++)
      for (let c = 0; c < 3; c++) error += Math.abs((pixels[p * 3 + c] as number) - (rgba[p * 4 + c] as number));
    // Mean error per channel stays small even though the picture has thousands of colours.
    expect(error / (width * height * 3)).toBeLessThan(24);
  });

  it("is self-contained, so its source can run in the render page", () => {
    const rebuilt = new Function(`return (${createGifEncoder.toString()})`)() as typeof createGifEncoder;
    const encoder = rebuilt(4, 4, 25);
    encoder.addFrame(frame(4, 4, 0, [0, 0, 0]));
    expect(decode(encoder.finish()).frames).toHaveLength(1);
  });
});
