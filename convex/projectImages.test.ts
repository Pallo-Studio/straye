import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { envForTests, setup, team } from "./test.setup";

const png = () =>
  Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=="),
    (c) => c.charCodeAt(0),
  ).buffer;
beforeEach(() => {
  for (const [key, value] of Object.entries(envForTests)) vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("custom project images", () => {
  it("stores a custom image, replaces it without leaking the old blob, and restores the domain icon on removal", async () => {
    const t = setup();
    const { users } = await team(t, { "editor@straye.dev": "editor" });
    const editor = users["editor@straye.dev"].as;
    const folderId = await editor.mutation(api.folders.createProject, { identity: "rendify.co" });
    await editor.action(api.projectImages.upload, { folderId, bytes: png() });
    const first = await t.run((ctx) => ctx.db.get(folderId));
    expect(first?.imageStorageId).toBeDefined();
    expect((await editor.query(api.folders.projectShortlist, { search: "" })).projects[0]?.imageUrl).toContain(
      "https://",
    );
    await editor.action(api.projectImages.upload, { folderId, bytes: png() });
    const second = await t.run((ctx) => ctx.db.get(folderId));
    expect(second?.imageStorageId).not.toBe(first?.imageStorageId);
    if (!first?.imageStorageId || !second?.imageStorageId) throw new Error("Missing image records");
    const firstId = first.imageStorageId;
    const secondId = second.imageStorageId;
    expect(await t.run((ctx) => ctx.db.system.get(firstId))).toBeNull();
    await editor.mutation(api.projectImages.remove, { folderId });
    expect(await t.run((ctx) => ctx.db.system.get(secondId))).toBeNull();
    expect((await editor.query(api.folders.projectShortlist, { search: "" })).projects[0]).toMatchObject({
      domain: "rendify.co",
      imageUrl: null,
    });
  });
  it("cleans up the image when deleting its empty project", async () => {
    const t = setup();
    const { users } = await team(t, { "editor@straye.dev": "editor" });
    const editor = users["editor@straye.dev"].as;
    const folderId = await editor.mutation(api.folders.createProject, { identity: "Brand" });
    await editor.action(api.projectImages.upload, { folderId, bytes: png() });
    const imageId = (await t.run((ctx) => ctx.db.get(folderId)))?.imageStorageId;
    await editor.mutation(api.folders.remove, { folderId });
    if (!imageId) throw new Error("Missing image record");
    expect(await t.run((ctx) => ctx.db.system.get(imageId))).toBeNull();
  });
  it("rejects viewers, other teams, invalid PNGs and oversized uploads", async () => {
    const t = setup();
    const { users } = await team(t, { "editor@straye.dev": "editor", "viewer@straye.dev": "viewer" });
    const other = await team(t, { "other@straye.dev": "editor" });
    const editor = users["editor@straye.dev"].as;
    const folderId = await editor.mutation(api.folders.createProject, { identity: "Brand" });
    await expect(
      users["viewer@straye.dev"].as.action(api.projectImages.upload, { folderId, bytes: png() }),
    ).rejects.toThrow(/not_allowed/);
    await expect(
      other.users["other@straye.dev"].as.action(api.projectImages.upload, { folderId, bytes: png() }),
    ).rejects.toThrow(/no longer exists/);
    await expect(
      editor.action(api.projectImages.upload, { folderId, bytes: new Uint8Array(100).buffer }),
    ).rejects.toThrow(/valid image/);
    await expect(
      editor.action(api.projectImages.upload, { folderId, bytes: new Uint8Array(512 * 1024 + 1).buffer }),
    ).rejects.toThrow(/smaller image/);
    expect((await t.run((ctx) => ctx.db.get(folderId)))?.imageStorageId).toBeUndefined();
  });
});
