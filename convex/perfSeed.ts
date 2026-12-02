"use node";

import { deflateSync } from "node:zlib";
import { type Animation, CanvasDoc, type NodeSpec, presetAnimation, ShellDoc } from "@straye/doc";
import { v } from "convex/values";
import * as Y from "yjs";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction } from "./_generated/server";
import { newAssetKey } from "./lib/assets";
import { blobStore } from "./lib/blobStore";
import { randomToken, sha256Hex } from "./lib/crypto";
import { appendUpdates, type LoadedDoc, loadDoc, saveDocs } from "./lib/docLoad";
import { assertPerfSeedAllowed } from "./lib/perfGuard";
import { SHELL } from "./lib/syncAccess";
import { THUMBNAIL_FORMAT } from "./lib/thumbnails";

// Seeds a local deployment for the perf suite (perf/, scripts/seed-perf.ts): an admin through the setup invite,
// dashboard files with thumbnails, a file with a few artboards, and a file whose page has 5,000 layers. Every
// function here is internal (run with `bunx convex run`, which needs the deployment's admin key) and refuses to run
// anywhere but a local deployment (lib/perfGuard.ts). Reruns find what an earlier run made by name and leave it.

/** Names the suite looks for. Kept in step with perf/seed.ts. */
const DASHBOARD_PREFIX = "Perf dashboard";
const ARTBOARDS_FILE = "Perf artboards";
const LAYERS_FILE = "Perf 5000 layers";
/** The same page with 50 of the drag artboard's layers animated (spin, pulse, float, fade loops), playing. */
const ANIMATED_FILE = "Perf 5000 layers, 50 animated";
const ANIMATED_LAYERS = 50;
const DRAG_TARGET = "Perf drag target";

/**
 * The setup invite for the first admin (invites.bootstrapInvite, as /setup's request makes), with a token this
 * action hands back instead of emailing, so the seed script can sign up through Better Auth like the join page does.
 * Null when that address is already on the team.
 */
export const setupInvite = internalAction({
  args: { email: v.string() },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { email }): Promise<string | null> => {
    assertPerfSeedAllowed();
    const token = randomToken();
    const team: { name: string; inviteId: Id<"invites"> } | null = await ctx.runMutation(
      internal.invites.bootstrapInvite,
      {
        email: email.trim().toLowerCase(),
        tokenHash: await sha256Hex(token),
      },
    );
    return team ? token : null;
  },
});

const layersSeed = v.object({
  fileId: v.id("files"),
  pageId: v.string(),
  nodeCount: v.number(),
  artboardId: v.string(),
  dragId: v.string(),
});

const seeded = v.object({
  teamId: v.id("teams"),
  dashboard: v.array(v.object({ fileId: v.id("files"), name: v.string() })),
  artboards: v.object({ fileId: v.id("files"), pageId: v.string(), artboardIds: v.array(v.string()) }),
  layers: layersSeed,
  animated: v.object({ ...layersSeed.fields, animatedCount: v.number() }),
});

export const seed = internalAction({
  args: { email: v.string(), dashboardFiles: v.number(), layers: v.number() },
  returns: seeded,
  handler: async (ctx, { email, dashboardFiles, layers }): Promise<typeof seeded.type> => {
    assertPerfSeedAllowed();
    const member: { teamId: Id<"teams">; userId: string } | null = await ctx.runQuery(internal.perfSeedData.memberOf, {
      email,
    });
    if (!member) throw new Error(`${email} isn't on the team yet: sign it up through the setup invite first.`);
    const { teamId, userId } = member;

    const names = Array.from(
      { length: dashboardFiles },
      (_, i) => `${DASHBOARD_PREFIX} ${String(i + 1).padStart(2, "0")}`,
    );
    const existing: { fileId: Id<"files">; name: string; hasThumbnail: boolean }[] = await ctx.runQuery(
      internal.perfSeedData.filesNamed,
      {
        teamId,
        names: [...names, ARTBOARDS_FILE, LAYERS_FILE, ANIMATED_FILE],
      },
    );
    const found = (name: string) => existing.find((file) => file.name === name);

    const dashboard: { fileId: Id<"files">; name: string }[] = [];
    for (const [i, name] of names.entries()) {
      const had = found(name);
      const fileId =
        had?.fileId ?? (await ctx.runMutation(internal.perfSeedData.createFile, { teamId, userId, name, shell: true }));
      if (!had?.hasThumbnail) await storeThumbnail(ctx, fileId, i);
      dashboard.push({ fileId, name });
    }

    const artboards = await ensureFile(
      ctx,
      { teamId, userId },
      found(ARTBOARDS_FILE),
      ARTBOARDS_FILE,
      (doc, pageId) => {
        const ids: string[] = [];
        for (let i = 0; i < 4; i++) {
          const id = doc.createArtboard(pageId, {
            name: `Artboard ${i + 1}`,
            styles: { display: "block", left: i * 1520, top: 0, backgroundColor: i % 2 ? "#F4F1EA" : "#FFFFFF" },
          });
          doc.insertSpecs(artboardContent(i, 12), { parentId: id });
          ids.push(id);
        }
        return ids;
      },
    );

    const big = await layersFile(ctx, { teamId, userId }, found(LAYERS_FILE), LAYERS_FILE, layers, 0);
    const animated = await layersFile(
      ctx,
      { teamId, userId },
      found(ANIMATED_FILE),
      ANIMATED_FILE,
      layers,
      ANIMATED_LAYERS,
    );
    return {
      teamId,
      dashboard,
      artboards: { fileId: artboards.fileId, pageId: artboards.pageId, artboardIds: artboards.artboardIds },
      layers: big,
      animated: { ...animated, animatedCount: ANIMATED_LAYERS },
    };
  },
});

/** Endless animations for the animated perf file, taken in turn: what a busy landing page plays. */
const LOOPS: Animation[] = [
  presetAnimation("spin"),
  presetAnimation("pulse"),
  presetAnimation("float"),
  { name: "fade", duration: 1200, easing: "easeInOut", iterations: "infinite", direction: "alternate" },
];

/**
 * The layers file: `layers` layers in artboards of 250, laid out 5 across so a zoom to fit still shows the drag
 * target big enough to grab. The first `animated` boxes of the drag target's artboard play endless animations.
 */
async function layersFile(
  ctx: ActionCtx,
  owner: { teamId: Id<"teams">; userId: string },
  had: { fileId: Id<"files">; name: string; hasThumbnail: boolean } | undefined,
  name: string,
  layers: number,
  animated: number,
) {
  const perArtboard = 250;
  const count = Math.max(1, Math.round(layers / perArtboard));
  const big = await ensureFile(ctx, owner, had, name, (doc, pageId) => {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = doc.createArtboard(pageId, {
        name: `Perf artboard ${i + 1}`,
        styles: { display: "block", left: (i % 5) * 1520, top: Math.floor(i / 5) * 980 },
      });
      const children = artboardContent(i, perArtboard - 1);
      // The last child is drawn on top, so a press at its centre lands on it.
      if (i === 0) {
        children[children.length - 1] = {
          type: "rectangle",
          name: DRAG_TARGET,
          styles: { position: "absolute", left: 400, top: 250, width: 640, height: 400, backgroundColor: "#3F6BFF" },
        };
        let playing = 0;
        for (const child of children) {
          if (playing >= animated || child.type !== "rectangle" || child.name === DRAG_TARGET) continue;
          child.animation = [LOOPS[playing % LOOPS.length] as Animation];
          playing++;
        }
      }
      doc.insertSpecs(children, { parentId: id });
      ids.push(id);
    }
    return ids;
  });

  const dragId = big.doc.allNodes().find((node) => node.name === DRAG_TARGET)?.id;
  // Every run drags the target and lets go where it started, but snapping at low zoom can leave it a little off,
  // and over many runs it walks away (once under the tool rail, where a press can't reach it). Put it back.
  const home = { left: "400px", top: "250px" };
  const at = dragId ? big.doc.node(dragId)?.styles : undefined;
  if (dragId && big.page && at && (at.left !== home.left || at.top !== home.top)) {
    big.doc.updateStyles(dragId, home);
    await saveDocs(ctx, big.fileId, [big.page], { by: "system", quiet: true });
  }
  const artboardId = big.artboardIds[0];
  if (!dragId || !artboardId) throw new Error(`"${name}" has no drag target.`);
  return { fileId: big.fileId, pageId: big.pageId, nodeCount: big.doc.allNodes().length, artboardId, dragId };
}

/** A grid of rectangles and labels inside an artboard, `n` layers in all, 16 across, none overlapping. */
function artboardContent(seed: number, n: number): NodeSpec[] {
  const specs: NodeSpec[] = [];
  const cols = 16;
  for (let j = 0; j < n; j++) {
    const left = 40 + (j % cols) * 85;
    const top = 40 + Math.floor(j / cols) * 50;
    const hue = (seed * 37 + j * 11) % 360;
    specs.push(
      j % 3 === 2
        ? {
            type: "text",
            name: `Label ${j}`,
            text: `Item ${j}`,
            styles: { position: "absolute", left, top, fontSize: 12, color: "#222222" },
          }
        : {
            type: "rectangle",
            name: `Box ${j}`,
            styles: {
              position: "absolute",
              left,
              top,
              width: 72,
              height: 40,
              borderRadius: 4,
              backgroundColor: `hsl(${hue} 70% 60%)`,
            },
          },
    );
  }
  return specs;
}

type Built = { fileId: Id<"files">; pageId: string; artboardIds: string[]; doc: CanvasDoc; page?: LoadedDoc };

/**
 * Finds the seeded file and reads its first page back, or writes it: the shell and one page built in memory with
 * packages/doc, appended as each doc's first update (lib/docLoad.ts appendUpdates), then published into the shell as
 * an edited page would be. A file an interrupted run left without artboards is archived and written again.
 */
async function ensureFile(
  ctx: ActionCtx,
  who: { teamId: Id<"teams">; userId: string },
  had: { fileId: Id<"files">; hasThumbnail: boolean } | undefined,
  name: string,
  build: (doc: CanvasDoc, pageId: string) => string[],
): Promise<Built> {
  if (had) {
    const shell = new ShellDoc((await loadDoc(ctx, had.fileId, SHELL)).ydoc);
    const pageId = shell.pages()[0]?.id;
    if (pageId) {
      const page = await loadDoc(ctx, had.fileId, pageId);
      const doc = new CanvasDoc(page.ydoc, { shell, pageId });
      const artboardIds = doc.childIds(null, pageId);
      if (artboardIds.length) {
        if (!had.hasThumbnail) await storeThumbnail(ctx, had.fileId, 7);
        return { fileId: had.fileId, pageId, artboardIds, doc, page };
      }
    }
    await ctx.runMutation(internal.perfSeedData.archive, { fileId: had.fileId, userId: who.userId });
  }
  const fileId = await ctx.runMutation(internal.perfSeedData.createFile, { ...who, name, shell: false });
  const shellY = new Y.Doc();
  const shell = new ShellDoc(shellY);
  const pageY = new Y.Doc();
  const writer = new CanvasDoc(new Y.Doc(), { shell, origin: "init" });
  const pageId = writer.createPage("Page 1");
  writer.dispose();
  const doc = new CanvasDoc(pageY, { shell, pageId, origin: "init" });
  const artboardIds = build(doc, pageId);
  await appendUpdates(
    ctx,
    fileId,
    [
      { doc: SHELL, data: Y.encodeStateAsUpdate(shellY) },
      { doc: pageId, data: Y.encodeStateAsUpdate(pageY) },
    ],
    { by: "system", quiet: true },
  );
  await ctx.runAction(internal.docWork.publish, { fileId, pageId });
  // A current thumbnail, so opening the file doesn't start drawing one while the suite measures.
  await storeThumbnail(ctx, fileId, 7);
  return { fileId, pageId, artboardIds, doc };
}

/** A small PNG card picture (a coloured block with a stripe), stored and set as the file's thumbnail. */
async function storeThumbnail(ctx: ActionCtx, fileId: Id<"files">, seed: number): Promise<void> {
  const key = newAssetKey("thumbnails", fileId, "png");
  await blobStore(ctx).put(key, thumbnailPng(seed), {
    contentType: "image/png",
    meta: { fileId },
    cacheControl: "public, max-age=31536000, immutable",
  });
  await ctx.runMutation(internal.rooms.setThumbnail, { fileId, key, format: THUMBNAIL_FORMAT });
}

function thumbnailPng(seed: number, width = 320, height = 200): Uint8Array {
  const hue = (seed * 47) % 360;
  const [r, g, b] = hsl(hue, 0.55, 0.7);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    const stripe = y > height * 0.4 && y < height * 0.6;
    for (let x = 0; x < width; x++) {
      const at = row + 1 + x * 3;
      raw[at] = stripe ? 255 : r;
      raw[at + 1] = stripe ? 255 : g;
      raw[at + 2] = stripe ? 255 : b;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function hsl(h: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}
