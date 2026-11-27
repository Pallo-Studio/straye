import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { cleanFamily, fontMeta, metaFromFileName, sniffFontFormat, weightFromName } from "./lib/fontMeta";
import { signFontToken, verifyFontToken } from "./lib/fontToken";
import { signRoomToken, verifyRoomToken } from "./lib/roomToken";
import { envForTests, setup, team } from "./test.setup";

const SECRET = "room-token-secret-for-tests";

beforeEach(() => {
  for (const [name, value] of Object.entries({
    ...envForTests,
    ROOM_TOKEN_SECRET: SECRET,
    INTERNAL_API_SECRET: "internal",
  })) {
    vi.stubEnv(name, value);
  }
  vi.spyOn(console, "warn").mockImplementation(() => {});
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

describe("font metadata", () => {
  it("names a font from the names inside it, grouping weights under the typographic family", () => {
    expect(
      fontMeta(
        {
          family: "Satoshi Bold",
          subfamily: "Regular",
          typographicFamily: "Satoshi",
          typographicSubfamily: "Bold",
          weightClass: 700,
        },
        "whatever.woff2",
      ),
    ).toEqual({ family: "Satoshi", weight: 700, style: "normal" });
    expect(fontMeta({ family: "Geist", subfamily: "SemiBold Italic" }, "x.ttf")).toEqual({
      family: "Geist",
      weight: 600,
      style: "italic",
    });
  });

  it("falls back to the file name", () => {
    expect(metaFromFileName("Satoshi-BoldItalic.woff2")).toEqual({ family: "Satoshi", weight: 700, style: "italic" });
    expect(metaFromFileName("GeneralSans_ExtraLight.otf")).toEqual({
      family: "General Sans",
      weight: 200,
      style: "normal",
    });
    expect(metaFromFileName("Brand Display.ttf")).toEqual({ family: "Brand Display", weight: 400, style: "normal" });
    expect(fontMeta({}, "Inter-Medium.woff")).toEqual({ family: "Inter", weight: 500, style: "normal" });
  });

  it("reads weights from style names, longest match first", () => {
    expect(weightFromName("ExtraBold")).toBe(800);
    expect(weightFromName("Semi Bold")).toBe(600);
    expect(weightFromName("UltraLight")).toBe(200);
    expect(weightFromName("Book")).toBe(400);
    expect(weightFromName("Wide")).toBeNull();
  });

  it("keeps family names safe for CSS", () => {
    expect(cleanFamily(' Evil"; } body { color: red ')).toBe("Evil body color red");
    expect(cleanFamily("Söhne Breit")).toBe("Söhne Breit");
    expect(cleanFamily("x".repeat(100))).toHaveLength(64);
  });

  it("tells font formats by their first bytes", () => {
    const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
    expect(sniffFontFormat(bytes("wOF2rest"))).toBe("woff2");
    expect(sniffFontFormat(bytes("wOFFrest"))).toBe("woff");
    expect(sniffFontFormat(bytes("OTTOrest"))).toBe("otf");
    expect(sniffFontFormat(new Uint8Array([0, 1, 0, 0, 9]))).toBe("ttf");
    expect(sniffFontFormat(bytes("<svg"))).toBeNull();
  });
});

describe("font passes", () => {
  it("never pass as room tokens, or the other way round", async () => {
    const font = await signFontToken(
      { kind: "fonts", teamId: "t", userId: "u", role: "editor", exp: Date.now() + 60_000 },
      SECRET,
    );
    expect(await verifyFontToken(font, SECRET)).toMatchObject({ teamId: "t", role: "editor" });
    expect(await verifyRoomToken(font, SECRET)).toBeNull();
    const room = await signRoomToken(
      { fileId: "f", userId: "u", name: "U", role: "editor", exp: Date.now() + 60_000 },
      SECRET,
    );
    expect(await verifyFontToken(room, SECRET)).toBeNull();
    expect(await verifyFontToken(font, "other")).toBeNull();
  });

  it("go to editors and admins of the team, not viewers or outsiders", async () => {
    const t = setup();
    const { teamId, users } = await team(t, people);
    const pass = await users["soren@straye.dev"].as.action(api.fonts.pass, {});
    expect(await verifyFontToken(pass.token, SECRET)).toMatchObject({ teamId, role: "editor" });
    await expect(users["tamsin@straye.dev"].as.action(api.fonts.pass, {})).resolves.toMatchObject({});
    await expect(users["maya@fieldnote.app"].as.action(api.fonts.pass, {})).rejects.toThrow(/Viewers can open files/);
    await expect(t.action(api.fonts.pass, {})).rejects.toThrow(/forbidden/);
  });
});

describe("team fonts", () => {
  it("are listed to everyone on the team, and replaced by a new upload of the same face", async () => {
    const t = setup();
    const { teamId, users } = await team(t, people);
    const register = (key: string, weight = 700) =>
      t.mutation(internal.fonts.register, {
        teamId,
        userId: users["soren@straye.dev"].userId,
        family: "Satoshi",
        weight,
        style: "normal",
        key,
        format: "woff2",
        fileName: "Satoshi-Bold.woff2",
        size: 1234,
      });
    expect(await register(`fonts/${teamId}/aaa.woff2`)).toMatchObject({ previous: null });
    await register(`fonts/${teamId}/ccc.woff2`, 400);
    // The same family, weight and style again: the row stays, the old file is handed back for deletion.
    expect(await register(`fonts/${teamId}/bbb.woff2`)).toMatchObject({ previous: `fonts/${teamId}/aaa.woff2` });

    const list = await users["maya@fieldnote.app"].as.query(api.fonts.list, {});
    expect(list.map((font) => [font.family, font.weight, font.url])).toEqual([
      ["Satoshi", 400, `/api/assets/fonts/${teamId}/ccc.woff2`],
      ["Satoshi", 700, `/api/assets/fonts/${teamId}/bbb.woff2`],
    ]);
    await expect(t.query(api.fonts.list, {})).rejects.toThrow(/forbidden/);
  });

  it("refuse a key from another team, and clean family names", async () => {
    const t = setup();
    const { teamId, users } = await team(t, people);
    const args = {
      teamId,
      userId: users["soren@straye.dev"].userId,
      weight: 400,
      style: "normal" as const,
      format: "woff2" as const,
      fileName: "x.woff2",
      size: 1,
    };
    expect(
      await t.mutation(internal.fonts.register, { ...args, family: "X", key: "fonts/someone-else/a.woff2" }),
    ).toEqual({
      id: null,
      previous: "fonts/someone-else/a.woff2",
    });
    await t.mutation(internal.fonts.register, { ...args, family: 'Bad"}', key: `fonts/${teamId}/a.woff2` });
    const [font] = await users["soren@straye.dev"].as.query(api.fonts.list, {});
    expect(font?.family).toBe("Bad");
  });

  it("are removed by family, returning every file to delete", async () => {
    const t = setup();
    const { teamId, users } = await team(t, people);
    for (const [weight, key] of [
      [400, "r"],
      [700, "b"],
    ] as const) {
      await t.mutation(internal.fonts.register, {
        teamId,
        userId: users["soren@straye.dev"].userId,
        family: "Satoshi",
        weight,
        style: "normal",
        key: `fonts/${teamId}/${key}.woff2`,
        format: "woff2",
        fileName: "s.woff2",
        size: 1,
      });
    }
    const keys = await t.mutation(internal.fonts.unregister, { teamId, family: "Satoshi" });
    expect(keys.sort()).toEqual([`fonts/${teamId}/b.woff2`, `fonts/${teamId}/r.woff2`]);
    expect(await users["soren@straye.dev"].as.query(api.fonts.list, {})).toEqual([]);
  });

  it("answer the Worker only with the internal secret", async () => {
    const t = setup();
    const body = JSON.stringify({ teamId: "x", family: "Satoshi" });
    expect(
      (await t.fetch("/fonts/unregister", { method: "POST", headers: { Authorization: "Bearer no" }, body })).status,
    ).toBe(401);
    expect(
      (await t.fetch("/fonts/unregister", { method: "POST", headers: { Authorization: "Bearer internal" }, body }))
        .status,
    ).toBe(200);
    expect(
      (await t.fetch("/fonts/register", { method: "POST", headers: { Authorization: "Bearer internal" }, body }))
        .status,
    ).toBe(400);
  });
});

describe("team fonts beyond the team", () => {
  async function withFont() {
    const t = setup();
    const { teamId, users } = await team(t, people);
    await t.mutation(internal.fonts.register, {
      teamId,
      userId: users["soren@straye.dev"].userId,
      family: "Satoshi",
      weight: 700,
      style: "normal",
      key: `fonts/${teamId}/aaa.woff2`,
      format: "woff2",
      fileName: "Satoshi-Bold.woff2",
      size: 1234,
    });
    const editor = users["soren@straye.dev"].as;
    const fileId = await editor.mutation(api.files.create, { name: "Brand" });
    return { t, teamId, users, editor, fileId };
  }

  it("reach someone with a share link only while the link works", async () => {
    const { t, editor, fileId } = await withFont();
    const slug = await editor.action(api.sharing.link, { fileId });
    expect(await t.query(api.fonts.shared, { slug })).toEqual([]);
    await editor.mutation(api.sharing.setAccess, { fileId, access: "link" });
    expect((await t.query(api.fonts.shared, { slug })).map((font) => font.family)).toEqual(["Satoshi"]);
    expect(await t.query(api.fonts.shared, { slug: "nope-nope" })).toEqual([]);
  });

  it("reach the MCP server for a key's team and for the render page of a file", async () => {
    const { t, fileId, editor } = await withFont();
    const { hash } = await (async () => {
      const { secret } = await editor.action(api.accessKeys.create, { name: "Bot" });
      const { sha256Hex } = await import("./lib/crypto");
      return { hash: await sha256Hex(secret) };
    })();
    const expected = [
      { family: "Satoshi", weight: 700, style: "normal", url: expect.stringMatching(/^\/api\/assets\/fonts\//) },
    ];
    expect(await t.query(internal.mcp.teamFonts, { hash })).toEqual(expected);
    expect(await t.query(internal.mcp.fileFonts, { fileId })).toEqual(expected);
    expect(await t.query(internal.mcp.fileFonts, { fileId: "not-a-file" })).toEqual([]);
  });

  it("go with the team: rows at once, R2 files through a purge", async () => {
    const { t, teamId, users } = await withFont();
    const calls: { path: string; body: unknown }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push({ path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body ?? "null")) });
      return Response.json({ ok: true, objects: 1, room: false });
    });
    vi.stubEnv("GATEWAY_URL", "https://gateway.test");
    vi.useFakeTimers();
    await users["tamsin@straye.dev"].as.mutation(api.teams.remove, { confirmName: "Straye team" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();
    expect(await t.run((ctx) => ctx.db.query("fonts").collect())).toEqual([]);
    expect(calls.filter((call) => call.path === "/api/internal/teams/purge-fonts")).toEqual([
      { path: "/api/internal/teams/purge-fonts", body: { teamId } },
    ]);
  });
});
