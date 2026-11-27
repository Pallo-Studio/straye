import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { envForTests, setup, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries({ ...envForTests, INTERNAL_API_SECRET: "internal" })) {
    vi.stubEnv(name, value);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = {
  "tamsin@straye.dev": "admin",
  "soren@straye.dev": "editor",
  "maya@fieldnote.app": "viewer",
} as const;

describe("version history", () => {
  it("records the room's versions and lists them newest first, with names", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const soren = users["soren@straye.dev"];
    const fileId = await soren.as.mutation(api.files.create, { name: "Buddy" });
    const key = (n: number) => `snapshots/${fileId}/${n}-0123456789abcdef.json`;

    await t.mutation(internal.versions.record, {
      fileId,
      key: key(1),
      createdAt: 1000,
      editors: [
        { userId: users["tamsin@straye.dev"].userId, edits: 3 },
        { userId: soren.userId, edits: 48 },
      ],
      name: null,
      namedBy: null,
    });
    await t.mutation(internal.versions.record, {
      fileId,
      key: key(2),
      createdAt: 2000,
      editors: [],
      name: "  Client   review v1 ",
      namedBy: soren.userId,
    });
    // Keys outside the file's folder, and unknown files, are ignored.
    expect(
      await t.mutation(internal.versions.record, {
        fileId,
        key: "snapshots/other/1-0123456789abcdef.json",
        createdAt: 1,
        editors: [],
        name: null,
        namedBy: null,
      }),
    ).toBeNull();

    const list = await users["maya@fieldnote.app"].as.query(api.versions.list, { fileId });
    expect(list.map((version) => version.name)).toEqual(["Client review v1", null]);
    expect(list[0]?.namedBy?.name).toBe("soren");
    expect(list[1]).toMatchObject({ edits: 51 });
    // Most edits first.
    expect(list[1]?.createdBy.map((person) => person.name)).toEqual(["soren", "tamsin"]);
  });

  it("lets editors rename versions, not viewers or other teams", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, {});
    const versionId = await t.mutation(internal.versions.record, {
      fileId,
      key: `snapshots/${fileId}/1-0123456789abcdef.json`,
      createdAt: 1,
      editors: [],
      name: null,
      namedBy: null,
    });
    if (!versionId) throw new Error("not recorded");

    await expect(
      users["maya@fieldnote.app"].as.mutation(api.versions.rename, { versionId, name: "Nope" }),
    ).rejects.toThrow(/Viewers/);
    await users["soren@straye.dev"].as.mutation(api.versions.rename, { versionId, name: "Before dark pass" });
    let [version] = await users["tamsin@straye.dev"].as.query(api.versions.list, { fileId });
    expect(version).toMatchObject({ name: "Before dark pass", namedBy: { name: "soren" } });

    // An empty name makes it an autosave again.
    await users["tamsin@straye.dev"].as.mutation(api.versions.rename, { versionId, name: " " });
    [version] = await users["tamsin@straye.dev"].as.query(api.versions.list, { fileId });
    expect(version).toMatchObject({ name: null, namedBy: null });

    const { users: others } = await team(t, { "someone@else.com": "admin" });
    await expect(others["someone@else.com"].as.query(api.versions.list, { fileId })).rejects.toThrow(
      /no longer exists/,
    );
  });

  it("takes versions from the Worker only with the internal secret", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, {});
    const body = JSON.stringify({
      fileId,
      key: `snapshots/${fileId}/5-0123456789abcdef.json`,
      createdAt: 5,
      editors: [{ userId: users["soren@straye.dev"].userId, edits: 2 }],
      name: null,
    });
    expect((await t.fetch("/rooms/snapshot", { method: "POST", body })).status).toBe(401);
    const response = await t.fetch("/rooms/snapshot", {
      method: "POST",
      headers: { Authorization: "Bearer internal" },
      body,
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { versionId: string | null }).versionId).toBeTruthy();
  });
});
