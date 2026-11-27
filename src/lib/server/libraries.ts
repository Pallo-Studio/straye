import type { LibraryCopy } from "@straye/doc";
import { canEdit, type RoomClaims } from "../../../convex/lib/roomToken";
import type { RoomBindings } from "./rooms";

// Team libraries on the Worker (Convex keeps the metadata, convex/libraries.ts):
//   POST /api/rooms/:fileId/library                    publish this file's components (editors); the body is the
//                                                      version the editor built from its doc (buildLibrary)
//   GET  /api/rooms/:fileId/libraries/:libraryFileId   the latest version of a team library, for this file to use
//   GET  /api/rooms/:fileId/library                    the version this file published last (editors), so Publish
//                                                      can say which components the next one removes
// Versions are plain JSON in R2 under libraries/<fileId>/, written once and never changed.

/** A library is components and tokens, never images: a few MB is far more than any real one needs. */
const MAX_LIBRARY_BYTES = 8 * 1024 * 1024;

const fail = (status: number, error: string) => Response.json({ ok: false, error }, { status });

function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function convex(env: RoomBindings): { base: string; secret: string } | null {
  const base = env.CONVEX_SITE_URL?.trim().replace(/\/+$/, "");
  const secret = env.INTERNAL_API_SECRET?.trim();
  return base && secret ? { base, secret } : null;
}

type StoredLibrary = Pick<LibraryCopy, "nodes" | "tokens">;

function isStoredLibrary(value: unknown): value is StoredLibrary {
  const copy = value as Partial<StoredLibrary> | null;
  return (
    !!copy &&
    Array.isArray(copy.nodes) &&
    Array.isArray(copy.tokens) &&
    copy.nodes.every((node) => typeof node?.id === "string" && typeof node.type === "string" && !!node.styles)
  );
}

/**
 * Components as people count them, the way Publish and Assets list them: a set of variants is one, as is each main
 * outside a set.
 */
export function countComponents(nodes: StoredLibrary["nodes"]): number {
  const sets = new Set(nodes.filter((node) => node.componentSet).map((node) => node.id));
  return sets.size + nodes.filter((node) => node.component && !(node.parentId && sets.has(node.parentId))).length;
}

export async function publishLibrary(request: Request, env: RoomBindings, claims: RoomClaims): Promise<Response> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > MAX_LIBRARY_BYTES) return fail(413, "This library is too big to publish (8 MB at most).");
  const text = await request.text();
  if (text.length > MAX_LIBRARY_BYTES) return fail(413, "This library is too big to publish (8 MB at most).");
  const body = (() => {
    try {
      return JSON.parse(text) as { library?: unknown; note?: unknown };
    } catch {
      return null;
    }
  })();
  if (!body || !isStoredLibrary(body.library)) return fail(400, "That isn't a library.");
  const library = { nodes: body.library.nodes, tokens: body.library.tokens };
  const componentCount = countComponents(library.nodes);
  if (!componentCount) return fail(400, "Make a component first: a library needs at least one.");
  const target = convex(env);
  if (!target) return fail(503, "CONVEX_SITE_URL or INTERNAL_API_SECRET is not set on the Worker.");

  const key = `libraries/${claims.fileId}/${randomKey()}.json`;
  await env.FILES.put(key, JSON.stringify(library), {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { fileId: claims.fileId, publishedBy: claims.userId },
  });
  const response = await fetch(`${target.base}/rooms/library`, {
    method: "POST",
    headers: { Authorization: `Bearer ${target.secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      fileId: claims.fileId,
      key,
      userId: claims.userId,
      componentCount,
      tokenCount: library.tokens.length,
      ...(typeof body.note === "string" ? { note: body.note } : {}),
    }),
  });
  if (!response.ok) {
    await env.FILES.delete(key);
    return fail(502, "Publishing didn't go through. Try again.");
  }
  const result = (await response.json()) as { version: number; name: string; publishedAt: number };
  return Response.json({ ok: true, version: result.version, name: result.name, publishedAt: result.publishedAt });
}

/** The latest version of `libraryFileId`, as a LibraryCopy ready for applyLibrary, if this file's team has it. */
export async function serveLibrary(env: RoomBindings, claims: RoomClaims, libraryFileId: string): Promise<Response> {
  if (!/^[\w-]+$/.test(libraryFileId)) return fail(404, "Not found.");
  if (libraryFileId === claims.fileId) return fail(400, "A file can't use itself as a library.");
  return readLatest(env, claims, libraryFileId);
}

/** This file's own latest published version, for its editors to compare with before publishing again. */
export async function servePublished(env: RoomBindings, claims: RoomClaims): Promise<Response> {
  if (!canEdit(claims.role)) return fail(403, "Viewers can open files but not change them.");
  return readLatest(env, claims, claims.fileId);
}

async function readLatest(env: RoomBindings, claims: RoomClaims, libraryFileId: string): Promise<Response> {
  const target = convex(env);
  if (!target) return fail(503, "CONVEX_SITE_URL or INTERNAL_API_SECRET is not set on the Worker.");
  const response = await fetch(`${target.base}/rooms/library-read`, {
    method: "POST",
    headers: { Authorization: `Bearer ${target.secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fileId: claims.fileId, libraryFileId, userId: claims.userId }),
  });
  if (response.status === 404) return fail(404, "That library isn't published to your team anymore.");
  if (!response.ok) return fail(502, "Reading the library didn't go through. Try again.");
  const meta = (await response.json()) as { key: string; version: number; name: string; publishedAt: number };
  const object = await env.FILES.get(meta.key);
  if (!object) return fail(404, "That library version is gone.");
  const stored = (await object.json()) as StoredLibrary;
  const copy: LibraryCopy = {
    fileId: libraryFileId,
    name: meta.name,
    version: meta.version,
    publishedAt: meta.publishedAt,
    nodes: stored.nodes,
    tokens: stored.tokens,
  };
  return Response.json({ ok: true, library: copy }, { headers: { "Cache-Control": "private, no-store" } });
}
