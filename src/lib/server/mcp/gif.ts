// A GIF encoder for video export's gif format (video.ts). It runs in the render page, next to the frames it encodes,
// so it is one self-contained function with everything it needs inside it: its source is handed to the page through
// the DevTools protocol, like the other page functions. Each frame gets its own palette of up to 256 colours: every
// colour it holds at 5 bits a channel when it has that few, else a median cut of them, with every pixel mapped to its
// nearest. Designs are mostly flat colour, which this keeps exact; gradients band a little, as GIFs do. The file loops forever (NETSCAPE2.0), and
// frame delays are whole hundredths of a second, carried so the total keeps pace with the frame rate.

export type GifEncoder = {
  /** One frame of RGBA pixels, width times height times 4, drawn over an opaque background. */
  addFrame(rgba: Uint8ClampedArray | Uint8Array): void;
  /** The whole file. */
  finish(): Uint8Array;
};

export function createGifEncoder(width: number, height: number, fps: number): GifEncoder {
  // A buffer that doubles as it fills: a clip runs to megabytes, too many for an array of numbers.
  let bytes = new Uint8Array(1 << 16);
  let length = 0;
  const byte = (value: number) => {
    if (length === bytes.length) {
      const grown = new Uint8Array(bytes.length * 2);
      grown.set(bytes);
      bytes = grown;
    }
    bytes[length++] = value & 0xff;
  };
  const word = (value: number) => {
    byte(value);
    byte(value >> 8);
  };
  const ascii = (text: string) => {
    for (let i = 0; i < text.length; i++) byte(text.charCodeAt(i));
  };
  let frames = 0;
  let elapsed = 0;

  // Header and logical screen: no global palette (each frame has its own), 8 bits a channel.
  ascii("GIF89a");
  word(width);
  word(height);
  byte(0x70);
  byte(0);
  byte(0);
  // Loop forever.
  byte(0x21);
  byte(0xff);
  byte(11);
  ascii("NETSCAPE2.0");
  byte(3);
  byte(1);
  word(0);
  byte(0);

  /** The frame's palette and each pixel's index in it. */
  const quantize = (rgba: Uint8ClampedArray | Uint8Array) => {
    const pixels = width * height;
    const counts = new Uint32Array(32768);
    const sums = new Float64Array(32768 * 3);
    const keys = new Uint16Array(pixels);
    for (let p = 0, i = 0; p < pixels; p++, i += 4) {
      const r = rgba[i] ?? 0;
      const g = rgba[i + 1] ?? 0;
      const b = rgba[i + 2] ?? 0;
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      keys[p] = key;
      counts[key] = (counts[key] ?? 0) + 1;
      sums[key * 3] = (sums[key * 3] ?? 0) + r;
      sums[key * 3 + 1] = (sums[key * 3 + 1] ?? 0) + g;
      sums[key * 3 + 2] = (sums[key * 3 + 2] ?? 0) + b;
    }
    const used: number[] = [];
    for (let key = 0; key < 32768; key++) if (counts[key]) used.push(key);
    // Up to 256 colour bins each get an entry of their own. Past that, median cut: the box of bins with the widest
    // spread (weighted by how many pixels it holds) splits at its weighted median along its widest channel, until
    // there are 256 boxes, and each box's entry is the average of its pixels.
    const channel = (key: number, c: number) => (c === 0 ? key >> 10 : c === 1 ? (key >> 5) & 31 : key & 31);
    let boxes: number[][] = [used];
    while (boxes.length < 256 && used.length > 256) {
      let pick = -1;
      let pickScore = 0;
      let pickChannel = 0;
      for (const [b, box] of boxes.entries()) {
        if (box.length < 2) continue;
        let weight = 0;
        for (const key of box) weight += counts[key] ?? 0;
        for (let c = 0; c < 3; c++) {
          let low = 31;
          let high = 0;
          for (const key of box) {
            const value = channel(key, c);
            if (value < low) low = value;
            if (value > high) high = value;
          }
          const score = (high - low) * Math.sqrt(weight);
          if (score > pickScore) {
            pickScore = score;
            pick = b;
            pickChannel = c;
          }
        }
      }
      if (pick < 0) break;
      const box = (boxes[pick] as number[]).slice().sort((a, b) => channel(a, pickChannel) - channel(b, pickChannel));
      let total = 0;
      for (const key of box) total += counts[key] ?? 0;
      let running = 0;
      let cut = 1;
      for (let i = 0; i < box.length - 1; i++) {
        running += counts[box[i] as number] ?? 0;
        cut = i + 1;
        if (running >= total / 2) break;
      }
      boxes = [...boxes.slice(0, pick), box.slice(0, cut), box.slice(cut), ...boxes.slice(pick + 1)];
    }
    if (used.length <= 256) boxes = used.map((key) => [key]);
    const palette = new Uint8Array(256 * 3);
    const nearest = new Int16Array(32768).fill(-1);
    for (const [index, box] of boxes.entries()) {
      let count = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (const key of box) {
        count += counts[key] ?? 0;
        r += sums[key * 3] ?? 0;
        g += sums[key * 3 + 1] ?? 0;
        b += sums[key * 3 + 2] ?? 0;
      }
      palette[index * 3] = Math.round(r / Math.max(1, count));
      palette[index * 3 + 1] = Math.round(g / Math.max(1, count));
      palette[index * 3 + 2] = Math.round(b / Math.max(1, count));
      // A bin with its own entry maps straight to it; the rest find their nearest below.
      if (box.length === 1) nearest[box[0] as number] = index;
    }
    const chosen = boxes;
    // Each other colour bin to its nearest palette entry, worked out once per bin.
    const indices = new Uint8Array(pixels);
    for (let p = 0; p < pixels; p++) {
      const key = keys[p] ?? 0;
      let index = nearest[key] ?? -1;
      if (index < 0) {
        const count = counts[key] ?? 1;
        const r = (sums[key * 3] ?? 0) / count;
        const g = (sums[key * 3 + 1] ?? 0) / count;
        const b = (sums[key * 3 + 2] ?? 0) / count;
        let best = 0;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (let c = 0; c < chosen.length; c++) {
          const dr = (palette[c * 3] ?? 0) - r;
          const dg = (palette[c * 3 + 1] ?? 0) - g;
          const db = (palette[c * 3 + 2] ?? 0) - b;
          const distance = dr * dr * 3 + dg * dg * 4 + db * db * 2;
          if (distance < bestDistance) {
            bestDistance = distance;
            best = c;
          }
        }
        index = best;
        nearest[key] = best;
      }
      indices[p] = index;
    }
    return { palette, indices };
  };

  /** The indices LZW-compressed at 8 bits a symbol, in sub-blocks of up to 255 bytes. */
  const compress = (indices: Uint8Array) => {
    const minCodeSize = 8;
    const clearCode = 1 << minCodeSize;
    const endCode = clearCode + 1;
    let nextCode = endCode + 1;
    let codeSize = minCodeSize + 1;
    let table = new Map<number, number>();
    const out: number[] = [];
    let bits = 0;
    let bitCount = 0;
    const emit = (code: number) => {
      bits |= code << bitCount;
      bitCount += codeSize;
      while (bitCount >= 8) {
        out.push(bits & 0xff);
        bits >>>= 8;
        bitCount -= 8;
      }
    };
    emit(clearCode);
    let prefix = indices[0] ?? 0;
    for (let i = 1; i < indices.length; i++) {
      const symbol = indices[i] ?? 0;
      const key = (prefix << 8) | symbol;
      const found = table.get(key);
      if (found !== undefined) {
        prefix = found;
        continue;
      }
      emit(prefix);
      if (nextCode === 4096) {
        emit(clearCode);
        nextCode = endCode + 1;
        codeSize = minCodeSize + 1;
        table = new Map();
      } else {
        if (nextCode >= 1 << codeSize) codeSize++;
        table.set(key, nextCode++);
      }
      prefix = symbol;
    }
    emit(prefix);
    emit(endCode);
    if (bitCount > 0) out.push(bits & 0xff);
    byte(minCodeSize);
    for (let at = 0; at < out.length; at += 255) {
      const block = out.slice(at, at + 255);
      byte(block.length);
      for (const value of block) byte(value);
    }
    byte(0);
  };

  return {
    addFrame(rgba) {
      // The frame's delay in hundredths: whole ones, carried so the clip keeps the frame rate's pace.
      const end = Math.round(((frames + 1) * 100) / fps);
      const delay = Math.max(1, end - elapsed);
      elapsed += delay;
      frames++;
      // Graphics control: drawn over (not combined with) the last frame, no transparency.
      byte(0x21);
      byte(0xf9);
      byte(4);
      byte(0x04);
      word(delay);
      byte(0);
      byte(0);
      const { palette, indices } = quantize(rgba);
      // Image descriptor, the whole screen, with its own 256-colour palette.
      byte(0x2c);
      word(0);
      word(0);
      word(width);
      word(height);
      byte(0x87);
      for (const value of palette) byte(value);
      compress(indices);
    },
    finish() {
      byte(0x3b);
      return bytes.slice(0, length);
    },
  };
}
