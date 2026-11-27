import { inflateSync, unzlibSync } from "fflate";
import { decompress as unzstd } from "fzstd";
import { ByteBuffer, compileSchema, decodeBinarySchema, parseSchema, type Schema } from "kiwi-schema";
import { FIGMA_PAYLOAD, FigmaPasteError } from "./marker";
import type { FigmaMessage } from "./types";

// Figma's clipboard. A copy in Figma puts HTML on the clipboard holding two base64 strings in comments:
//   <span data-metadata="<!--(figmeta)BASE64 JSON(/figmeta)-->"></span><span data-buffer="<!--(figma)BASE64(/figma)-->">
// The buffer is a fig-kiwi archive, the same container as a .fig file's canvas: the 8 byte prelude "fig-kiwi", a
// little-endian uint32 version, then chunks, each a uint32 length and its bytes. With two chunks the first is the
// kiwi schema (raw deflate) and the second the message (zstd, or raw deflate in older copies); with one, the message
// alone, read with the schema kept here (fig.kiwi, from open-pencil, MIT). The message is Figma's multiplayer
// Message: nodeChanges (every copied node, flat, each naming its parent) and blobs (vector path commands, and image
// bytes when Figma embeds them). Format notes from open-pencil's and Grida's readers; kiwi is Evan Wallace's (MIT).

const META = /\(figmeta\)([\s\S]*?)\(\/figmeta\)/;

export type FigmaMeta = { fileKey?: string; pasteID?: number; dataType?: string };

export type FigmaClipboard = { meta: FigmaMeta; message: FigmaMessage; blobs: Uint8Array[] };

function base64Bytes(text: string): Uint8Array {
  const clean = text
    .replace(/[^A-Za-z0-9+/=_-]/g, "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** A fig-kiwi archive's chunks, or null when the bytes aren't one. */
export function archiveChunks(bytes: Uint8Array): Uint8Array[] | null {
  if (bytes.length < 12 || new TextDecoder().decode(bytes.subarray(0, 4)) !== "fig-") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: Uint8Array[] = [];
  let offset = 12;
  while (offset + 4 <= bytes.length) {
    const length = view.getUint32(offset, true);
    offset += 4;
    if (offset + length > bytes.length) return null;
    chunks.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  return chunks.length ? chunks : null;
}

function isZstd(bytes: Uint8Array): boolean {
  return bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd;
}

function inflate(bytes: Uint8Array): Uint8Array {
  if (isZstd(bytes)) return unzstd(bytes);
  try {
    return inflateSync(bytes);
  } catch {
    return unzlibSync(bytes);
  }
}

type Compiled = { decodeMessage(bytes: Uint8Array): FigmaMessage };

const compiled = new Map<string, Compiled>();

/** The schema kept here, for copies that don't carry their own. Loaded only when one turns up. */
async function bundledSchema(): Promise<Compiled> {
  const cached = compiled.get("bundled");
  if (cached) return cached;
  const text = (await import("./fig.kiwi?raw")).default;
  const schema = compileSchema(parseSchema(text)) as unknown as Compiled;
  compiled.set("bundled", schema);
  return schema;
}

function embeddedSchema(chunk: Uint8Array): Compiled | null {
  try {
    const schema: Schema = decodeBinarySchema(new ByteBuffer(inflate(chunk)));
    if (!schema.definitions.some((definition) => definition.name === "NodeChange")) return null;
    return compileSchema(schema) as unknown as Compiled;
  } catch {
    return null;
  }
}

function readMeta(html: string): FigmaMeta {
  const match = META.exec(html);
  if (!match?.[1]) return {};
  try {
    return JSON.parse(new TextDecoder().decode(base64Bytes(match[1]))) as FigmaMeta;
  } catch {
    return {};
  }
}

/** Decodes the Figma copy in clipboard HTML. Throws FigmaPasteError when it is there but unreadable. */
export async function decodeFigmaClipboard(html: string): Promise<FigmaClipboard> {
  const payload = FIGMA_PAYLOAD.exec(html)?.[1];
  if (!payload) throw new FigmaPasteError("This isn't a copy from Figma.");
  let bytes: Uint8Array;
  try {
    bytes = base64Bytes(payload);
  } catch {
    throw new FigmaPasteError("Figma's copy came through damaged. Copy it again.");
  }
  const chunks = archiveChunks(bytes);
  if (!chunks) throw new FigmaPasteError("Figma's copy is in a format Straye doesn't know.");
  const data = chunks.length > 1 ? chunks[1] : chunks[0];
  if (!data) throw new FigmaPasteError("Figma's copy is empty.");
  let raw: Uint8Array;
  try {
    raw = inflate(data);
  } catch {
    throw new FigmaPasteError("Figma's copy couldn't be unpacked.");
  }
  // The copy's own schema first (it matches the Figma that made it); the kept one when there is none or it fails.
  const schemas: (() => Compiled | null | Promise<Compiled>)[] = [];
  if (chunks.length > 1 && chunks[0]) {
    const first = chunks[0];
    schemas.push(() => embeddedSchema(first));
  }
  schemas.push(bundledSchema);
  for (const load of schemas) {
    const schema = await load();
    if (!schema) continue;
    try {
      const message = schema.decodeMessage(raw);
      const blobs = (message.blobs ?? []).map((blob) => toBytes(blob.bytes));
      return { meta: readMeta(html), message, blobs };
    } catch {
      // Try the next schema.
    }
  }
  throw new FigmaPasteError("This Figma copy is from a newer Figma than Straye can read.");
}

function toBytes(value: Uint8Array | Record<string, number> | number[] | undefined): Uint8Array {
  if (!value) return new Uint8Array();
  if (value instanceof Uint8Array) return value;
  return new Uint8Array(Array.isArray(value) ? value : Object.values(value));
}
