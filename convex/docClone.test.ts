import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { moveAssetKeys, moveDocAssets } from "./lib/cloneAssets";
import { deleteFileForGood } from "./purge";
import { envForTests, setup, type T, team } from "./test.setup";

// A copy of a file owns its images: duplicating copies every upload its docs point at, and its card picture, to the
// copy's own keys and points the copy there, so deleting the original for good leaves the copy whole.

const SITE = "https://example.convex.site";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  for (const [name, value] of Object.entries({ ...envForTests, CONVEX_SITE_URL: SITE })) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const HEX = "0123456789abcdef01234567";

describe("moving asset keys", () => {
  it("moves the original's keys whatever base their URL has, and leaves anything else alone", () => {
    const text = [
      `url("${SITE}/assets/assets/orig/${HEX}.png")`,
      `https://cdn.straye.test/assets/orig/${HEX}.webm`,
      `/assets/assets/orig/${HEX}.png`,
      `${SITE}/assets/assets/other/${HEX}.png`,
      "https://example.com/assets/orig/not-a-key.png",
    ].join(" ");
    const moved = moveAssetKeys(text, "orig", "copy");
    expect(moved.text).toBe(
      [
        `url("${SITE}/assets/assets/copy/${HEX}.png")`,
        `https://cdn.straye.test/assets/copy/${HEX}.webm`,
        `/assets/assets/copy/${HEX}.png`,
        `${SITE}/assets/assets/other/${HEX}.png`,
        "https://example.com/assets/orig/not-a-key.png",
      ].join(" "),
    );
    expect(moved.keys.sort()).toEqual([`assets/orig/${HEX}.png`, `assets/orig/${HEX}.webm`]);
  });

  it("rewrites strings in nested maps, arrays and JSON values of a doc loaded from updates", () => {
    const source = new Y.Doc();
    const node = new Y.Map<unknown>();
    source.getMap("nodes").set("n1", node);
    const styles = new Y.Map<string>();
    node.set("styles", styles);
    styles.set("backgroundImage", `url(${SITE}/assets/assets/orig/${HEX}.png)`);
    node.set("video", { src: `${SITE}/assets/assets/orig/${HEX}.mp4`, loop: true });
    source.getArray("renames").push([`${SITE}/assets/assets/orig/${HEX}.gif`]);
    // As a clone loads it: from an update, its top-level types untyped.
    const loaded = new Y.Doc();
    Y.applyUpdate(loaded, Y.encodeStateAsUpdate(source));
    const keys = moveDocAssets(loaded, "orig", "copy");
    expect(keys.sort()).toEqual([`assets/orig/${HEX}.gif`, `assets/orig/${HEX}.mp4`, `assets/orig/${HEX}.png`]);
    const json = JSON.stringify(loaded.toJSON());
    expect(json).not.toContain("/orig/");
    expect(json).toContain(`assets/copy/${HEX}.mp4`);
  });
});

/** The URL a doc's nodes hold, read from the file's updates the way a browser would apply them. */
async function docText(t: T, fileId: Id<"files">): Promise<string> {
  const rows = await t.run((ctx) =>
    ctx.db
      .query("docUpdates")
      .withIndex("by_file", (q) => q.eq("fileId", fileId))
      .collect(),
  );
  const docs = new Map<string, Y.Doc>();
  for (const row of rows) {
    const ydoc = docs.get(row.doc) ?? new Y.Doc();
    Y.applyUpdate(ydoc, new Uint8Array(row.data));
    docs.set(row.doc, ydoc);
  }
  return [...docs.values()]
    .map((ydoc) => {
      ydoc.getMap("nodes");
      return JSON.stringify(ydoc.toJSON());
    })
    .join("\n");
}

const blob = (t: T, key: string) => t.query(internal.blobs.find, { key });

describe("duplicating a file", () => {
  it("copies its images and card picture to the copy's own keys, and deleting the original leaves them", async () => {
    const t = setup();
    const { users } = await team(t, { "soren@straye.dev": "editor" });
    const editor = users["soren@straye.dev"];
    const original = (await editor.as.mutation(api.files.create, { name: "Original" })) as Id<"files">;

    // An image an agent placed (stored as an upload), on the original's first page.
    const url = await t.action(internal.assets.storeAsset, {
      fileId: original,
      agentKeyId: "k1",
      bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3]).buffer,
      type: "image/png",
    });
    expect(url).toMatch(new RegExp(`^${SITE}/assets/assets/${original}/[a-f0-9]{24}\\.png$`));
    const outline = JSON.parse(
      await t.action(internal.docOps.run, { fileId: original, op: "outline", args: "{}" }),
    ) as { result: { pages: { id: string }[] } };
    const pageId = outline.result.pages[0]?.id as string;
    const wrote = JSON.parse(
      await t.action(internal.docOps.run, {
        fileId: original,
        op: "pageMcp",
        args: JSON.stringify({
          pageId,
          call: {
            tool: "write_html",
            args: {
              html: `<img src="${url}" style="width: 40px; height: 40px">`,
              targetNodeId: `root_node_${pageId}`,
              mode: "insert-children",
            },
            file: { id: original, name: "Original" },
            focus: null,
            origin: envForTests.SITE_URL,
            agent: { keyId: "k1", name: "Agent" },
          },
        }),
      }),
    ) as { ok: boolean };
    expect(wrote.ok).toBe(true);

    // Its card picture.
    const thumbnailKey = `thumbnails/${original}/${HEX}.webp`;
    await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }));
      await ctx.db.insert("blobs", { key: thumbnailKey, storageId, size: 3, contentType: "image/webp", meta: {} });
      await ctx.db.patch(original, { thumbnailKey });
    });

    const [copy] = await editor.as.mutation(api.files.duplicate, { fileIds: [original] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const copyId = copy?.id as Id<"files">;
    const originalKey = url.slice(`${SITE}/assets/`.length);
    const copyKey = originalKey.replace(`assets/${original}/`, `assets/${copyId}/`);

    const text = await docText(t, copyId);
    expect(text).toContain(`${SITE}/assets/${copyKey}`);
    expect(text).not.toContain(`/assets/${original}/`);
    expect(await blob(t, copyKey)).toMatchObject({ size: 7, meta: { fileId: copyId } });
    const copied = await t.run((ctx) => ctx.db.get(copyId));
    expect(copied?.thumbnailKey).toMatch(new RegExp(`^thumbnails/${copyId}/[a-f0-9]{24}\\.webp$`));
    // The original keeps its own.
    expect(await docText(t, original)).toContain(`/assets/${original}/`);

    // Deleted for good: its blobs are purged, the copy's stay.
    await t.run(async (ctx) => {
      const file = await ctx.db.get(original);
      if (file) await deleteFileForGood(ctx, file);
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await blob(t, originalKey)).toBeNull();
    expect(await blob(t, thumbnailKey)).toBeNull();
    expect(await blob(t, copyKey)).not.toBeNull();
    expect(await blob(t, copied?.thumbnailKey as string)).not.toBeNull();
  });
});
