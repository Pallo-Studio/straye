import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { cleanFamily, fontMeta, metaFromFileName, sniffFontFormat, weightFromName } from "./lib/fontMeta";
import { blobKeys, envForTests, setup, storeBlob, team, uploaded } from "./test.setup";

const SECRET = "room-token-secret-for-tests";

beforeEach(() => {
  for (const [name, value] of Object.entries({
    ...envForTests,
    ROOM_TOKEN_SECRET: SECRET,
    INTERNAL_API_SECRET: "internal",
    CONVEX_SITE_URL: "https://convex.test",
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

const WOFF2 = "wOF2 and the rest of a font file";

describe("font uploads", () => {
  const face = { family: "Satoshi", weight: 700, style: "normal" as const, fileName: "Satoshi-Bold.woff2" };

  it("go from editors and admins straight to storage, and are registered under the team's fonts/", async () => {
    const t = setup();
    const { teamId, users } = await team(t, people);
    const editor = users["soren@straye.dev"].as;
    const target = await editor.mutation(api.fonts.uploadUrl, {});
    expect(target).toMatchObject({ method: "POST" });
    const storageId = await uploaded(t, WOFF2, "font/woff2");
    const { url } = await editor.action(api.uploadsNode.finishFont, { uploadId: target.uploadId, storageId, ...face });
    expect(url).toMatch(new RegExp(`^https://convex\\.test/assets/fonts/${teamId}/[a-f0-9]{24}\\.woff2$`));
    const [font] = await users["maya@fieldnote.app"].as.query(api.fonts.list, {});
    expect(font).toMatchObject({ family: "Satoshi", weight: 700, url });
    // Served at its URL, as a font any origin may load in @font-face.
    const served = await t.fetch(new URL(url).pathname);
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("font/woff2");
    expect(served.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(await served.text()).toBe(WOFF2);

    // The same face again replaces the file.
    const admin = users["tamsin@straye.dev"].as;
    const next = await admin.mutation(api.fonts.uploadUrl, {});
    const again = await uploaded(t, WOFF2, "font/woff2");
    await admin.action(api.uploadsNode.finishFont, { uploadId: next.uploadId, storageId: again, ...face });
    expect(await blobKeys(t)).toHaveLength(1);
    expect(await blobKeys(t)).not.toContain(new URL(url).pathname.slice("/assets/".length));
  });

  it("refuse viewers, outsiders, files that aren't fonts and fonts over 10 MB, deleting what was refused", async () => {
    const t = setup();
    const { users } = await team(t, people);
    await expect(users["maya@fieldnote.app"].as.mutation(api.fonts.uploadUrl, {})).rejects.toThrow(
      /Viewers can open files/,
    );
    await expect(t.mutation(api.fonts.uploadUrl, {})).rejects.toThrow(/forbidden/);
    const editor = users["soren@straye.dev"].as;
    const refused = async (body: Uint8Array | string, message: RegExp) => {
      const target = await editor.mutation(api.fonts.uploadUrl, {});
      const storageId = await uploaded(t, body, "font/woff2");
      await expect(
        editor.action(api.uploadsNode.finishFont, { uploadId: target.uploadId, storageId, ...face }),
      ).rejects.toThrow(message);
      expect(await t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
    };
    // A viewer can't finish an editor's upload, and nothing of it is deleted.
    const target = await editor.mutation(api.fonts.uploadUrl, {});
    const pending = await uploaded(t, WOFF2, "font/woff2");
    await expect(
      users["maya@fieldnote.app"].as.action(api.uploadsNode.finishFont, {
        uploadId: target.uploadId,
        storageId: pending,
        ...face,
      }),
    ).rejects.toThrow(/Viewers can open files/);
    expect(await t.run((ctx) => ctx.db.system.get(pending))).not.toBeNull();
    await refused("<svg onload=alert(1)>", /isn't a font/);
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(new TextEncoder().encode("wOF2"));
    await refused(big, /up to 10 MB/);
    expect(await blobKeys(t)).toEqual([]);
  });

  it("are removed by family with their files, by editors only", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"].as;
    for (const weight of [400, 700]) {
      const target = await editor.mutation(api.fonts.uploadUrl, {});
      const storageId = await uploaded(t, WOFF2, "font/woff2");
      await editor.action(api.uploadsNode.finishFont, { uploadId: target.uploadId, storageId, ...face, weight });
    }
    expect(await blobKeys(t)).toHaveLength(2);
    await expect(users["maya@fieldnote.app"].as.mutation(api.fonts.remove, { family: "Satoshi" })).rejects.toThrow(
      /Viewers can open files/,
    );
    expect(await editor.mutation(api.fonts.remove, { family: "Satoshi" })).toBe(2);
    expect(await editor.query(api.fonts.list, {})).toEqual([]);
    expect(await blobKeys(t)).toEqual([]);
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
    // The same family, weight and style again: the row stays, the old file is deleted and its key handed back.
    expect(await register(`fonts/${teamId}/bbb.woff2`)).toMatchObject({ previous: `fonts/${teamId}/aaa.woff2` });

    const list = await users["maya@fieldnote.app"].as.query(api.fonts.list, {});
    expect(list.map((font) => [font.family, font.weight, font.url])).toEqual([
      ["Satoshi", 400, `https://convex.test/assets/fonts/${teamId}/ccc.woff2`],
      ["Satoshi", 700, `https://convex.test/assets/fonts/${teamId}/bbb.woff2`],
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

  it("are removed by family, with their files", async () => {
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
    await storeBlob(t, `fonts/${teamId}/b.woff2`, WOFF2);
    const keys = await t.mutation(internal.fonts.unregister, { teamId, family: "Satoshi" });
    expect(keys.sort()).toEqual([`fonts/${teamId}/b.woff2`, `fonts/${teamId}/r.woff2`]);
    expect(await blobKeys(t)).toEqual([]);
    expect(await users["soren@straye.dev"].as.query(api.fonts.list, {})).toEqual([]);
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
      {
        family: "Satoshi",
        weight: 700,
        style: "normal",
        url: expect.stringMatching(/^https:\/\/convex\.test\/assets\/fonts\//),
      },
    ];
    expect(await t.query(internal.mcp.teamFonts, { hash })).toEqual(expected);
    expect(await t.query(internal.mcp.fileFonts, { fileId })).toEqual(expected);
    expect(await t.query(internal.mcp.fileFonts, { fileId: "not-a-file" })).toEqual([]);
  });

  it("go with the team: rows at once, files through a purge", async () => {
    const { t, teamId, users } = await withFont();
    await storeBlob(t, `fonts/${teamId}/aaa.woff2`, WOFF2);
    await storeBlob(t, "fonts/other-team/bbb.woff2", WOFF2);
    vi.useFakeTimers();
    await users["tamsin@straye.dev"].as.mutation(api.teams.remove, { confirmName: "Straye team" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();
    expect(await t.run((ctx) => ctx.db.query("fonts").collect())).toEqual([]);
    expect(await blobKeys(t)).toEqual(["fonts/other-team/bbb.woff2"]);
    const purge = (await t.run((ctx) => ctx.db.query("purges").collect())).find((row) => row.kind === "teamFonts");
    expect(purge).toMatchObject({ fileId: teamId, kind: "teamFonts", status: "done", removed: { objects: 1 } });
  });
});
