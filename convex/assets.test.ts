import { readFileSync } from "node:fs";
import type { NodeData } from "@straye/doc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { assetKeyFromUrl, assetUrl } from "./lib/assets";
import { EXPORT_LINK_TTL_MS } from "./lib/exportLinks";
import { blobKeys, envForTests, setup, type T, team, uploaded } from "./test.setup";

const SECRET = "room-token-secret-for-tests";
const SITE = "https://convex.test";

beforeEach(() => {
  for (const [name, value] of Object.entries({ ...envForTests, ROOM_TOKEN_SECRET: SECRET, CONVEX_SITE_URL: SITE }))
    vi.stubEnv(name, value);
  vi.stubEnv("ASSET_ORIGIN", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = { "tamsin@straye.dev": "admin", "soren@straye.dev": "editor", "maya@fieldnote.app": "viewer" } as const;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
/** The first bytes of an MP4: a box size, then "ftyp". */
const MP4 = new Uint8Array(1000).map((_, index) => index % 251);
MP4.set([0, 0, 0, 24, ...new TextEncoder().encode("ftypisom")]);

async function scene() {
  const t = setup();
  const { teamId, users } = await team(t, people);
  const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Uploads" });
  const pass = async (email: keyof typeof people, file = fileId) =>
    (await users[email].as.action(api.rooms.token, { fileId: file })).token;
  return {
    t,
    teamId,
    users,
    fileId,
    editor: await pass("soren@straye.dev"),
    viewer: await pass("maya@fieldnote.app"),
    pass,
  };
}

/** What a browser does: ask for a target, send the bytes to Convex storage, then finish. */
async function upload(
  t: T,
  pass: string,
  body: Uint8Array | string,
  type: string,
  kind: "asset" | "thumbnail" = "asset",
) {
  const target = await t.mutation(api.assets.uploadUrl, { pass, kind, type });
  expect(target).toMatchObject({ method: "POST" });
  const storageId = await uploaded(t, body, type);
  const finish = () =>
    t.action(api.uploadsNode.finishAsset, { pass, uploadId: target.uploadId, kind, storageId, format: 2 });
  return { storageId, uploadId: target.uploadId, finish, done: finish() };
}

const pathOf = (url: string) => {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
};

describe("asset URLs", () => {
  it("are absolute, on the Convex site's /assets or the public asset origin, and read back to their key", () => {
    const key = "assets/file1/0123456789abcdef01234567.png";
    expect(assetUrl(key)).toBe(`${SITE}/assets/${key}`);
    expect(assetKeyFromUrl(`${SITE}/assets/${key}`)).toBe(key);
    expect(assetKeyFromUrl(`/assets/${key}`)).toBe(key);
    vi.stubEnv("ASSET_ORIGIN", "https://assets.straye.test/");
    expect(assetUrl(key)).toBe(`https://assets.straye.test/${key}`);
    expect(assetKeyFromUrl(`https://assets.straye.test/${key}?v=1`)).toBe(key);
    // Still recognised: uploads made before the origin was set point at the Convex route.
    expect(assetKeyFromUrl(`${SITE}/assets/${key}`)).toBe(key);
    for (const other of [
      `https://example.com/assets/${key}`,
      `${SITE}/assets/snapshots/file1/1-0123456789abcdef.json`,
      `${SITE}/assets/assets/file1/../../secret`,
      "data:image/png;base64,AAAA",
    ])
      expect(assetKeyFromUrl(other)).toBeNull();
  });
});

describe("uploads", () => {
  it("record an editor's image under the file's assets/ and serve it from its URL", async () => {
    const { t, editor, fileId } = await scene();
    const { done } = await upload(t, editor, PNG, "image/png");
    const { key, url } = await done;
    expect(key).toMatch(new RegExp(`^assets/${fileId}/[a-f0-9]{24}\\.png$`));
    expect(url).toBe(`${SITE}/assets/${key}`);
    const served = await t.fetch(pathOf(url));
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("image/png");
    expect(served.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);
  });

  it("refuse viewers an upload target, and a forged or viewer pass can't finish or delete someone else's upload", async () => {
    const { t, viewer, editor } = await scene();
    await expect(t.mutation(api.assets.uploadUrl, { pass: viewer, kind: "asset", type: "image/png" })).rejects.toThrow(
      /Viewers can open files/,
    );
    // An editor's upload, finished: its blob is recorded.
    const mine = await upload(t, editor, PNG, "image/png");
    const { key } = await mine.done;
    for (const pass of [viewer, "forged"]) {
      await expect(
        t.action(api.uploadsNode.finishAsset, {
          pass,
          uploadId: mine.uploadId,
          kind: "asset",
          storageId: mine.storageId,
        }),
      ).rejects.toThrow();
    }
    // Nothing of the editor's was touched.
    expect(await blobKeys(t)).toEqual([key]);
    expect(await t.run((ctx) => ctx.db.system.get(mine.storageId))).not.toBeNull();
  });

  it("record an upload's bytes once: a second upload can't claim them, and finishing again answers the same", async () => {
    const { t, editor } = await scene();
    const first = await upload(t, editor, PNG, "image/png");
    const done = await first.done;
    // Finishing the same upload again (a retry) returns what it became, writing nothing more.
    expect(await first.finish()).toEqual(done);
    // Another upload pointing at the first one's bytes is refused, and doesn't delete them.
    const other = await t.mutation(api.assets.uploadUrl, { pass: editor, kind: "asset", type: "image/png" });
    await expect(
      t.action(api.uploadsNode.finishAsset, {
        pass: editor,
        uploadId: other.uploadId,
        kind: "asset",
        storageId: first.storageId,
      }),
    ).rejects.toThrow(/already used/);
    expect(await blobKeys(t)).toEqual([done.key]);
    expect(await t.run((ctx) => ctx.db.system.get(first.storageId))).not.toBeNull();
  });

  it("refuse types Straye can't place, files over the limit, and clips that aren't the container they claim", async () => {
    const { t, editor } = await scene();
    await expect(t.mutation(api.assets.uploadUrl, { pass: editor, kind: "asset", type: "text/html" })).rejects.toThrow(
      /isn't an image, video or Rive file/,
    );
    // The target is asked for as a PNG; what counts is the type the bytes were sent with, checked on finishing.
    const refused = async (body: Uint8Array | string, type: string, message: RegExp, kind?: "thumbnail") => {
      const which = kind ?? "asset";
      const target = await t.mutation(api.assets.uploadUrl, {
        pass: editor,
        kind: which,
        type: which === "thumbnail" ? "image/webp" : "image/png",
      });
      const storageId = await uploaded(t, body, type);
      await expect(
        t.action(api.uploadsNode.finishAsset, { pass: editor, uploadId: target.uploadId, kind: which, storageId }),
      ).rejects.toThrow(message);
      // A refused upload's own bytes are deleted.
      expect(await t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
    };
    // The type the bytes were sent with counts, not the one asked for.
    await refused("<html><script>alert(1)</script>", "text/html", /isn't an image, video or Rive file/);
    await refused(new Uint8Array(25 * 1024 * 1024 + 1), "image/png", /up to 25 MB/);
    await refused(new Uint8Array(0), "image/png", /empty/);
    await refused(PNG, "video/mp4", /isn't a playable MP4 video/);
    await refused(MP4, "video/webm", /isn't a playable WEBM video/);
    await refused(PNG, "image/gif", /Thumbnails are images/, "thumbnail");
    await refused(new Uint8Array(2 * 1024 * 1024 + 1), "image/webp", /up to 2 MB/, "thumbnail");
    expect(await blobKeys(t)).toEqual([]);

    const { done } = await upload(t, editor, MP4, "video/mp4");
    expect((await done).key).toMatch(/\.mp4$/);
  });

  it("make a thumbnail the file's card picture, deleting the one it replaces, and a retry keeps the new one", async () => {
    const { t, users, editor, fileId } = await scene();
    const first = await (await upload(t, editor, PNG, "image/webp", "thumbnail")).done;
    expect(first.key).toMatch(new RegExp(`^thumbnails/${fileId}/[a-f0-9]{24}\\.webp$`));
    const latest = await upload(t, editor, PNG, "image/webp", "thumbnail");
    const second = await latest.done;
    expect(await latest.finish()).toEqual(second);
    expect(await blobKeys(t)).toEqual([second.key]);
    const file = await t.run((ctx) => ctx.db.get(fileId as Id<"files">));
    expect(file).toMatchObject({ thumbnailKey: second.key, thumbnailFormat: 2 });
    const [card] = (await users["soren@straye.dev"].as.query(api.files.recents, {})).filter(
      (row) => row._id === fileId,
    );
    expect(card?.thumbnailUrl).toBe(second.url);
  });
});

/** Rive's example .riv (src/editor/embeds/fixtures): "RIVE", then format version 7. */
const RIV = new Uint8Array(
  readFileSync(new URL("../src/editor/embeds/fixtures/digital_music_player.riv", import.meta.url)),
);

describe("Rive files", () => {
  const MB = 1024 ** 2;

  it("upload as .riv assets, checked by their first bytes and served as application/x-rive", async () => {
    const { t, editor, fileId } = await scene();
    const { done } = await upload(t, editor, RIV, "application/x-rive");
    const { key, url } = await done;
    expect(key).toMatch(new RegExp(`^assets/${fileId}/[a-f0-9]{24}\\.riv$`));
    const served = await t.fetch(pathOf(url));
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("application/x-rive");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(RIV);
  });

  it("refuse bytes that aren't a .riv the runtime reads, files over 20 MB and empty files", async () => {
    const { t, editor } = await scene();
    const refused = async (body: Uint8Array, message: RegExp) => {
      const target = await t.mutation(api.assets.uploadUrl, {
        pass: editor,
        kind: "asset",
        type: "application/x-rive",
      });
      const storageId = await uploaded(t, body, "application/x-rive");
      await expect(
        t.action(api.uploadsNode.finishAsset, { pass: editor, uploadId: target.uploadId, kind: "asset", storageId }),
      ).rejects.toThrow(message);
      expect(await t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
    };
    // A PNG sent as a Rive file: the fingerprint decides, not the type it came with.
    await refused(PNG, /isn't a Rive file/);
    // The right fingerprint, but a format version the pinned runtime can't read.
    const old = RIV.slice();
    old[4] = 6;
    await refused(old, /format version 6; Straye plays version 7/);
    const big = new Uint8Array(20 * MB + 1);
    big.set(RIV.subarray(0, 16));
    await refused(big, /Rive files can be up to 20 MB/);
    await refused(new Uint8Array(0), /empty/);
    expect(await blobKeys(t)).toEqual([]);
  });

  it("count against the workspace's storage, refused when it is full", async () => {
    vi.stubEnv("CREEM_API_KEY", "creem_test_key");
    vi.stubEnv("CREEM_WEBHOOK_SECRET", "whsec_test");
    const { t, teamId, users, editor, fileId } = await scene();
    await t.run((ctx) => ctx.db.patch(teamId, { plan: "free" }));
    // The workspace fills up to just under the size of the .riv.
    const status = await users["soren@straye.dev"].as.query(api.billing.status, {});
    expect(status.storageLimit).toBeGreaterThan(0);
    await t.mutation(internal.blobs.record, {
      key: `assets/${fileId}/aaaaaaaaaaaaaaaaaaaaaaaa.png`,
      size: (status.storageLimit ?? 0) - status.storageUsed - RIV.byteLength + 1,
      contentType: "image/png",
      meta: {},
    });
    const target = await t.mutation(api.assets.uploadUrl, { pass: editor, kind: "asset", type: "application/x-rive" });
    const storageId = await uploaded(t, RIV, "application/x-rive");
    await expect(
      t.action(api.uploadsNode.finishAsset, { pass: editor, uploadId: target.uploadId, kind: "asset", storageId }),
    ).rejects.toThrow(/storage/);
    // And the same for files the MCP server stores (place_rive).
    await expect(
      t.action(internal.assets.storeAsset, {
        fileId: fileId as Id<"files">,
        agentKeyId: "k1",
        bytes: RIV.slice().buffer,
        type: "application/x-rive",
      }),
    ).rejects.toThrow(/storage/);
  });

  it("stored by the MCP server are checked the same way", async () => {
    const { t, fileId } = await scene();
    const store = (bytes: Uint8Array) =>
      t.action(internal.assets.storeAsset, {
        fileId: fileId as Id<"files">,
        agentKeyId: "k1",
        bytes: bytes.slice().buffer,
        type: "application/x-rive",
      });
    expect(await store(RIV)).toMatch(/\/assets\/assets\/.+\.riv$/);
    await expect(store(PNG)).rejects.toThrow(/isn't a Rive file/);
    const big = new Uint8Array(20 * MB + 1);
    big.set(RIV.subarray(0, 16));
    await expect(store(big)).rejects.toThrow(/up to 20 MB/);
  });
});

describe("finishing an upload that was cut off", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lets the same caller finish again once the claim's lease ran out", async () => {
    const { t, editor, users } = await scene();
    const target = await t.mutation(api.assets.uploadUrl, { pass: editor, kind: "asset", type: "image/png" });
    const storageId = await uploaded(t, PNG, "image/png");
    const fileId = (await t.run((ctx) => ctx.db.get(target.uploadId)))?.fileId;
    // A finish that claimed the upload and then died.
    await t.mutation(internal.uploads.claim, {
      uploadId: target.uploadId,
      by: users["soren@straye.dev"].userId,
      kind: "asset",
      fileId,
      storageId,
    });
    const finish = () =>
      t.action(api.uploadsNode.finishAsset, { pass: editor, uploadId: target.uploadId, kind: "asset", storageId });
    await expect(finish()).rejects.toThrow(/already being finished/);
    vi.advanceTimersByTime(6 * 60_000);
    const fresh = (await users["soren@straye.dev"].as.action(api.rooms.token, { fileId: fileId as Id<"files"> })).token;
    const done = await t.action(api.uploadsNode.finishAsset, {
      pass: fresh,
      uploadId: target.uploadId,
      kind: "asset",
      storageId,
    });
    expect(done.key).toMatch(/\.png$/);
  });

  it("answers with what an interrupted finish already recorded", async () => {
    const { t, editor, users } = await scene();
    const target = await t.mutation(api.assets.uploadUrl, { pass: editor, kind: "asset", type: "image/png" });
    const storageId = await uploaded(t, PNG, "image/png");
    const row = await t.run((ctx) => ctx.db.get(target.uploadId));
    await t.mutation(internal.uploads.claim, {
      uploadId: target.uploadId,
      by: users["soren@straye.dev"].userId,
      kind: "asset",
      fileId: row?.fileId,
      storageId,
    });
    // It got as far as recording the blob, then stopped before saying so.
    const key = `assets/${row?.fileId}/0123456789abcdef01234567.png`;
    await t.mutation(internal.blobs.record, {
      key,
      storageId,
      size: PNG.byteLength,
      contentType: "image/png",
      meta: {},
    });
    vi.advanceTimersByTime(6 * 60_000);
    const fresh = (await users["soren@straye.dev"].as.action(api.rooms.token, { fileId: row?.fileId as Id<"files"> }))
      .token;
    const done = await t.action(api.uploadsNode.finishAsset, {
      pass: fresh,
      uploadId: target.uploadId,
      kind: "asset",
      storageId,
    });
    expect(done.key).toBe(key);
    expect(await blobKeys(t)).toEqual([key]);
  });

  it("sets the thumbnail an interrupted finish had stored but not yet made the file's card", async () => {
    const { t, editor, users, fileId } = await scene();
    const target = await t.mutation(api.assets.uploadUrl, { pass: editor, kind: "thumbnail", type: "image/webp" });
    const storageId = await uploaded(t, PNG, "image/webp");
    await t.mutation(internal.uploads.claim, {
      uploadId: target.uploadId,
      by: users["soren@straye.dev"].userId,
      kind: "thumbnail",
      fileId: fileId as Id<"files">,
      storageId,
    });
    const key = `thumbnails/${fileId}/0123456789abcdef01234567.webp`;
    await t.mutation(internal.blobs.record, {
      key,
      storageId,
      size: PNG.byteLength,
      contentType: "image/webp",
      meta: {},
    });
    vi.advanceTimersByTime(6 * 60_000);
    const fresh = (await users["soren@straye.dev"].as.action(api.rooms.token, { fileId: fileId as Id<"files"> })).token;
    await t.action(api.uploadsNode.finishAsset, {
      pass: fresh,
      uploadId: target.uploadId,
      kind: "thumbnail",
      storageId,
    });
    expect((await t.run((ctx) => ctx.db.get(fileId as Id<"files">)))?.thumbnailKey).toBe(key);
  });

  it("registers the font an interrupted finish had stored but not yet registered", async () => {
    const { t, users, teamId } = await scene();
    const editor = users["soren@straye.dev"].as;
    const target = await editor.mutation(api.fonts.uploadUrl, {});
    const storageId = await uploaded(t, "wOF2 and the rest", "font/woff2");
    await t.mutation(internal.uploads.claim, {
      uploadId: target.uploadId,
      by: users["soren@straye.dev"].userId,
      kind: "font",
      teamId: teamId as Id<"teams">,
      storageId,
    });
    const key = `fonts/${teamId}/0123456789abcdef01234567.woff2`;
    await t.mutation(internal.blobs.record, { key, storageId, size: 17, contentType: "font/woff2", meta: {} });
    vi.advanceTimersByTime(6 * 60_000);
    const face = { family: "Satoshi", weight: 700, style: "normal" as const, fileName: "Satoshi.woff2" };
    const done = await editor.action(api.uploadsNode.finishFont, { uploadId: target.uploadId, storageId, ...face });
    expect(done.url).toContain(key);
    expect((await editor.query(api.fonts.list, {})).map((font) => font.family)).toEqual(["Satoshi"]);
  });

  it("keeps an expired staged upload's record while R2 isn't configured", async () => {
    const { t, users, fileId } = await scene();
    await t.run((ctx) =>
      ctx.db.insert("pendingUploads", {
        kind: "asset",
        fileId: fileId as Id<"files">,
        by: users["soren@straye.dev"].userId,
        backend: "r2",
        stagingKey: "staging/abc",
        expiresAt: Date.now() - 1,
      }),
    );
    await t.mutation(internal.uploads.expire, {});
    expect(await t.run((ctx) => ctx.db.query("pendingUploads").collect())).toHaveLength(1);
  });
});

describe("asset URLs by backend", () => {
  it("keep a Convex-stored blob on the Convex route even with a public asset origin set", async () => {
    const { t, users, editor, fileId } = await scene();
    const { key } = await (await upload(t, editor, PNG, "image/webp", "thumbnail")).done;
    vi.stubEnv("ASSET_ORIGIN", "https://assets.straye.test");
    const [card] = (await users["soren@straye.dev"].as.query(api.files.recents, {})).filter(
      (row) => row._id === fileId,
    );
    expect(card?.thumbnailUrl).toBe(`${SITE}/assets/${key}`);
  });
});

describe("serving assets", () => {
  it("answers byte ranges for clips, and 416 past the end", async () => {
    const { t, editor } = await scene();
    const { url } = await (await upload(t, editor, MP4, "video/mp4")).done;
    const part = await t.fetch(pathOf(url), { headers: { Range: "bytes=10-19" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("Content-Range")).toBe(`bytes 10-19/${MP4.byteLength}`);
    expect(part.headers.get("Accept-Ranges")).toBe("bytes");
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(MP4.slice(10, 20));
    const tail = await t.fetch(pathOf(url), { headers: { Range: "bytes=-100" } });
    expect(tail.headers.get("Content-Range")).toBe(`bytes 900-999/${MP4.byteLength}`);
    const whole = await t.fetch(pathOf(url));
    expect(whole.status).toBe(200);
    expect((await whole.arrayBuffer()).byteLength).toBe(MP4.byteLength);
    const past = await t.fetch(pathOf(url), { headers: { Range: "bytes=5000-" } });
    expect(past.status).toBe(416);
    expect(past.headers.get("Content-Range")).toBe(`bytes */${MP4.byteLength}`);
  });

  it("sandboxes SVGs, types them by their key, and answers 404 for anything that isn't a stored asset", async () => {
    const { t, editor } = await scene();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const { url } = await (await upload(t, editor, svg, "image/svg+xml")).done;
    const served = await t.fetch(pathOf(url));
    expect(served.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(served.headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    expect(served.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(
      (await t.fetch(pathOf(url), { headers: { "If-None-Match": served.headers.get("ETag") ?? "" } })).status,
    ).toBe(304);
    for (const path of [
      "/assets/assets/f/0123456789abcdef01234567.png",
      "/assets/../../secret",
      "/assets/snapshots/f/1-0123456789abcdef.json",
    ])
      expect((await t.fetch(path)).status).toBe(404);
  });
});

describe("exports", () => {
  it("download through a signed link that stops working after an hour", async () => {
    const { t, fileId } = await scene();
    const bytes = new TextEncoder().encode("%PDF-1.7 a whole design");
    const stored = await t.action(internal.assets.storeExport, {
      fileId: fileId as Id<"files">,
      agentKeyId: "k1",
      name: 'Hero / "final"',
      extension: "pdf",
      contentType: "application/pdf",
      bytes: bytes.slice().buffer as ArrayBuffer,
    });
    expect(stored.fileName).toBe("Hero final.pdf");
    expect(stored.url).toMatch(new RegExp(`^${SITE}/assets/exports/${fileId}/[a-f0-9]{24}\\.pdf\\?expires=\\d+&sig=`));
    expect(stored.expiresAt).toBeGreaterThan(Date.now() + EXPORT_LINK_TTL_MS - 5_000);
    const ok = await t.fetch(pathOf(stored.url));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Content-Type")).toBe("application/pdf");
    expect(ok.headers.get("Content-Disposition")).toBe('attachment; filename="Hero final.pdf"');
    expect(ok.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await ok.text()).toBe("%PDF-1.7 a whole design");

    // Without the signature, with a forged one, or once expired: refused.
    expect((await t.fetch(new URL(stored.url).pathname)).status).toBe(403);
    expect((await t.fetch(pathOf(stored.url).replace(/sig=[^&]+/, "sig=forged"))).status).toBe(403);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(Date.now() + EXPORT_LINK_TTL_MS + 1_000);
    expect((await t.fetch(pathOf(stored.url))).status).toBe(403);
  });
});

describe("images agents pass as data: URLs", () => {
  it("are stored with the file like uploads, and served", async () => {
    const { t, fileId } = await scene();
    const dataUrl = `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`;
    const url = await t.action(internal.assets.storeDataUrl, {
      fileId: fileId as Id<"files">,
      agentKeyId: "k1",
      dataUrl,
    });
    const key = assetKeyFromUrl(url);
    expect(key).toMatch(new RegExp(`^assets/${fileId}/[a-f0-9]{24}\\.png$`));
    const row = await t.run((ctx) =>
      ctx.db
        .query("blobs")
        .withIndex("by_key", (q) => q.eq("key", key ?? ""))
        .unique(),
    );
    expect(row?.meta).toEqual({ fileId, uploadedBy: "agent:k1" });
    expect(new Uint8Array(await (await t.fetch(pathOf(url))).arrayBuffer())).toEqual(PNG);

    const store = (value: string) =>
      t.action(internal.assets.storeDataUrl, { fileId: fileId as Id<"files">, agentKeyId: "k1", dataUrl: value });
    await expect(store("data:text/html;base64,PGgxPg==")).rejects.toThrow(/isn't an image Straye can place/);
    await expect(store("data:image/png;base64,%%%")).rejects.toThrow(/isn't valid base64/);
    await expect(store("https://example.com/a.png")).rejects.toThrow(/isn't an image/);
  });
});

const node = (id: string, extra: Partial<NodeData> = {}) =>
  ({ id, type: "frame", name: id, styles: {}, parentId: null, ...extra }) as NodeData;

describe("team libraries", () => {
  it("publish from an editor's file and serve the latest version to the team's other files", async () => {
    const { t, users, editor, viewer, fileId, pass } = await scene();
    const library = { nodes: [node("button", { component: {} })], tokens: [] };
    const publish = (as: string, value: unknown = library, note?: string) =>
      t.action(api.libraries.publish, { pass: as, library: JSON.stringify(value), ...(note ? { note } : {}) });

    await expect(publish(viewer)).rejects.toThrow(/Viewers can open files/);
    await expect(publish(editor, { nodes: [], tokens: [] })).rejects.toThrow(/Make a component first/);
    await expect(publish(editor, { oops: true })).rejects.toThrow(/isn't a library/);
    expect(await publish(editor, library, "First")).toMatchObject({ version: 1, name: "Uploads" });
    expect(await publish(editor)).toMatchObject({ version: 2 });
    expect(await blobKeys(t)).toHaveLength(2);

    const other = await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Uses it" });
    const reader = await pass("maya@fieldnote.app", other);
    const copy = JSON.parse(await t.action(api.libraries.latest, { pass: reader, libraryFileId: fileId }));
    expect(copy).toMatchObject({ fileId, name: "Uploads", version: 2, nodes: library.nodes, tokens: [] });
    // The file's own last version, for its editors only; a file can't use itself.
    expect(JSON.parse(await t.action(api.libraries.latest, { pass: editor })).version).toBe(2);
    await expect(t.action(api.libraries.latest, { pass: viewer })).rejects.toThrow(/Viewers can open files/);
    await expect(t.action(api.libraries.latest, { pass: editor, libraryFileId: fileId })).rejects.toThrow(
      /can't use itself/,
    );

    // Another team's file can't read it.
    const outsiders = await team(t, { "dan@linewise.io": "admin" }, { name: "Elsewhere" });
    const theirs = await outsiders.users["dan@linewise.io"].as.mutation(api.files.create, { name: "Theirs" });
    const theirPass = (await outsiders.users["dan@linewise.io"].as.action(api.rooms.token, { fileId: theirs })).token;
    await expect(t.action(api.libraries.latest, { pass: theirPass, libraryFileId: fileId })).rejects.toThrow(
      /isn't published to your team/,
    );
  });
});
