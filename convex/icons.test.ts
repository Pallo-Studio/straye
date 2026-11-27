import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { RECENT_LIMIT, remember } from "./icons";
import { envForTests, setup, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = { "tamsin@straye.dev": "admin", "soren@straye.dev": "editor" } as const;

describe("icon preferences", () => {
  it("keep recent icons per person, newest first and each once", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const soren = users["soren@straye.dev"].as;
    const tamsin = users["tamsin@straye.dev"].as;
    expect(await soren.query(api.icons.preferences, {})).toEqual({ recents: [], favorites: [] });
    await soren.mutation(api.icons.recordUse, { icons: ["lucide:search", "lucide:heart"] });
    await soren.mutation(api.icons.recordUse, { icons: ["lucide:search", "not an icon"] });
    expect((await soren.query(api.icons.preferences, {})).recents).toEqual(["lucide:search", "lucide:heart"]);
    expect((await tamsin.query(api.icons.preferences, {})).recents).toEqual([]);
  });

  it("toggle favourites", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const soren = users["soren@straye.dev"].as;
    expect(await soren.mutation(api.icons.toggleFavorite, { icon: "hugeicons:home-01" })).toBe(true);
    expect((await soren.query(api.icons.preferences, {})).favorites).toEqual(["hugeicons:home-01"]);
    expect(await soren.mutation(api.icons.toggleFavorite, { icon: "hugeicons:home-01" })).toBe(false);
    expect((await soren.query(api.icons.preferences, {})).favorites).toEqual([]);
    await expect(soren.mutation(api.icons.toggleFavorite, { icon: "<script>" })).rejects.toThrow(/isn't an icon/);
  });

  it("cap recents", () => {
    let list: string[] = [];
    for (let i = 0; i < 40; i++) list = remember(list, `lucide:icon-${i}`, RECENT_LIMIT);
    expect(list).toHaveLength(RECENT_LIMIT);
    expect(list[0]).toBe("lucide:icon-39");
  });
});
