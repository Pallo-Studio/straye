import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { assetKeyFromUrl } from "./lib/assets";
import { blobKeys, envForTests, setup, team } from "./test.setup";

// Keeping a pasted Spline scene with a file (uploadsNode.ts fetchSplineScene): fetched once through the guarded
// fetch (render/network.ts, stubbed here: the test has no network), checked, and kept against the storage quota.

const network = vi.hoisted(() => ({
  answer: (_url: string): Response => new Response(null, { status: 404 }),
  allowed: (_url: string): boolean => true,
  fetched: [] as string[],
}));

vi.mock("../src/lib/server/render/network", async (actual) => ({
  ...(await actual<typeof import("../src/lib/server/render/network")>()),
  mayLoad: async (url: string) => network.allowed(url),
  publicFetch: async (url: string) => {
    network.fetched.push(String(url));
    return network.answer(String(url));
  },
}));

const SECRET = "room-token-secret-for-tests";
const SITE = "https://convex.test";
const SOURCE = "https://prod.spline.design/6Wq1Q7YGyM-iab9i/scene.splinecode";
const MB = 1024 * 1024;
/** The first bytes every .splinecode surveyed starts with, then some body. */
const SCENE = new Uint8Array(2000);
SCENE.set([0xd4, 0x72, 0x40, 0x95, 0xa6, 0x73, 0x63, 0x68, 0x65, 0x6d, 0x61]);

beforeEach(() => {
  for (const [name, value] of Object.entries({ ...envForTests, ROOM_TOKEN_SECRET: SECRET, CONVEX_SITE_URL: SITE }))
    vi.stubEnv(name, value);
  vi.stubEnv("ASSET_ORIGIN", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  network.answer = () => new Response(SCENE);
  network.allowed = () => true;
  network.fetched = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = { "tamsin@straye.dev": "admin", "soren@straye.dev": "editor", "maya@fieldnote.app": "viewer" } as const;

async function scene() {
  const t = setup();
  const { teamId, users } = await team(t, people);
  const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Scenes" });
  const pass = async (email: keyof typeof people) => (await users[email].as.action(api.rooms.token, { fileId })).token;
  return { t, teamId, users, fileId, editor: await pass("soren@straye.dev"), viewer: await pass("maya@fieldnote.app") };
}

describe("keeping a pasted Spline scene", () => {
  it("fetches the code export once and keeps it with the file, served as a .splinecode", async () => {
    const { t, editor, fileId } = await scene();
    const kept = await t.action(api.uploadsNode.fetchSplineScene, { pass: editor, url: `  ${SOURCE}  ` });
    expect(kept).toMatchObject({ sourceUrl: SOURCE, bytes: SCENE.byteLength });
    expect(network.fetched).toEqual([SOURCE]);
    const key = assetKeyFromUrl(kept.url) as string;
    expect(key).toMatch(new RegExp(`^assets/${fileId}/[a-f0-9]{24}\\.splinecode$`));
    expect(await blobKeys(t)).toContain(key);
    const served = await t.fetch(new URL(kept.url).pathname);
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("application/x-splinecode");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(SCENE);
  });

  it("tells whoever pasted another kind of Spline link what to copy, fetching nothing", async () => {
    const { t, editor } = await scene();
    const keep = (url: string) => t.action(api.uploadsNode.fetchSplineScene, { pass: editor, url });
    await expect(keep("https://my.spline.design/robotfollowcursorforlandingpage-abc/")).rejects.toThrow(
      /viewer link \(my\.spline\.design\).*Export, then Code/,
    );
    await expect(keep("https://app.spline.design/file/1b58b5de")).rejects.toThrow(/Spline editor/);
    await expect(keep("https://example.com/scene.splinecode")).rejects.toThrow(/isn't a Spline link/);
    expect(network.fetched).toEqual([]);
  });

  it("refuses viewers, pages that aren't scenes, scenes over 25 MB and hosts inside the network", async () => {
    const { t, editor, viewer } = await scene();
    const keep = (pass = editor) => t.action(api.uploadsNode.fetchSplineScene, { pass, url: SOURCE });
    await expect(keep(viewer)).rejects.toThrow(/Viewers can open files but not change them/);
    network.answer = () => new Response("<!doctype html><title>Spline</title>");
    await expect(keep()).rejects.toThrow(/web page, not a Spline scene/);
    network.answer = () => new Response(new Uint8Array(10), { headers: { "content-length": String(26 * MB) } });
    await expect(keep()).rejects.toThrow(/Spline scenes can be up to 25 MB/);
    const big = new Uint8Array(25 * MB + 1);
    big.set(SCENE.subarray(0, 16));
    network.answer = () => new Response(big);
    await expect(keep()).rejects.toThrow(/Spline scenes can be up to 25 MB/);
    network.answer = () =>
      new Response(null, { status: 302, headers: { location: "https://10.0.0.5/scene.splinecode" } });
    network.allowed = (url) => !url.includes("10.0.0.5");
    await expect(keep()).rejects.toThrow(/can't fetch https:\/\/10\.0\.0\.5/);
  });

  it("counts against the workspace's storage, refused when it is full, for pastes and agents alike", async () => {
    vi.stubEnv("CREEM_API_KEY", "creem_test_key");
    vi.stubEnv("CREEM_WEBHOOK_SECRET", "whsec_test");
    const { t, teamId, users, editor, fileId } = await scene();
    await t.run((ctx) => ctx.db.patch(teamId, { plan: "free" }));
    const status = await users["soren@straye.dev"].as.query(api.billing.status, {});
    await t.mutation(internal.blobs.record, {
      key: `assets/${fileId}/aaaaaaaaaaaaaaaaaaaaaaaa.png`,
      size: (status.storageLimit ?? 0) - status.storageUsed - SCENE.byteLength + 1,
      contentType: "image/png",
      meta: {},
    });
    await expect(t.action(api.uploadsNode.fetchSplineScene, { pass: editor, url: SOURCE })).rejects.toThrow(/storage/);
    // place_spline keeps its scenes through the same store.
    await expect(
      t.action(internal.assets.storeAsset, {
        fileId: fileId as Id<"files">,
        agentKeyId: "k1",
        bytes: SCENE.slice().buffer,
        type: "application/x-splinecode",
      }),
    ).rejects.toThrow(/storage/);
  });
});
