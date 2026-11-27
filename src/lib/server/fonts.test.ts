import { afterEach, describe, expect, it, vi } from "vitest";
import { signFontToken } from "../../../convex/lib/fontToken";
import { signRoomToken } from "../../../convex/lib/roomToken";
import { type FontBindings, handleFontRoute } from "./fonts";

const SECRET = "room-secret";

function bindings() {
  const stored = new Map<string, Uint8Array>();
  const env: FontBindings = {
    ROOM_TOKEN_SECRET: SECRET,
    INTERNAL_API_SECRET: "internal",
    CONVEX_SITE_URL: "https://convex.test",
    FILES: {
      put: async (key: string, value: unknown) => {
        stored.set(key, value as Uint8Array);
        return null as unknown as R2Object;
      },
      delete: async (key: string | string[]) => {
        for (const k of [key].flat()) stored.delete(k);
      },
    },
  };
  return { env, stored };
}

const pass = () =>
  signFontToken({ kind: "fonts", teamId: "team1", userId: "user1", role: "editor", exp: Date.now() + 60_000 }, SECRET);

const woff2 = Uint8Array.from("wOF2 and then the rest of the font", (c) => c.charCodeAt(0));

function upload(token: string, body: Uint8Array, family = "Satoshi") {
  return new Request("https://canvas.test/api/fonts", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "font/woff2",
      "X-Font-Family": encodeURIComponent(family),
      "X-Font-Weight": "700",
      "X-Font-Style": "normal",
      "X-Font-File": encodeURIComponent("Satoshi-Bold.woff2"),
    },
    body: new Blob([body as BlobPart]),
  });
}

afterEach(() => vi.restoreAllMocks());

describe("font uploads", () => {
  it("store the file under the team, register it with Convex, and free a replaced file", async () => {
    const { env, stored } = bindings();
    stored.set("fonts/team1/old.woff2", new Uint8Array(1));
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true, id: "font1", previous: "fonts/team1/old.woff2" });
    });
    const response = await handleFontRoute(upload(await pass(), woff2), env);
    expect(response.status).toBe(200);
    const [call] = calls;
    expect(call?.url).toBe("https://convex.test/fonts/register");
    expect(call?.body).toMatchObject({
      teamId: "team1",
      family: "Satoshi",
      weight: 700,
      style: "normal",
      format: "woff2",
    });
    const key = call?.body.key as string;
    expect(key).toMatch(/^fonts\/team1\/[a-f0-9]{24}\.woff2$/);
    expect(stored.has(key)).toBe(true);
    expect(stored.has("fonts/team1/old.woff2")).toBe(false);
  });

  it("refuse files that aren't fonts, and requests without a font pass", async () => {
    const { env, stored } = bindings();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ ok: true, id: "x", previous: null }));
    const svg = Uint8Array.from("<svg onload=alert(1)>", (c) => c.charCodeAt(0));
    expect((await handleFontRoute(upload(await pass(), svg), env)).status).toBe(415);
    const room = await signRoomToken(
      { fileId: "f", userId: "u", name: "U", role: "editor", exp: Date.now() + 60_000 },
      SECRET,
    );
    expect((await handleFontRoute(upload(room, woff2), env)).status).toBe(401);
    expect(stored.size).toBe(0);
  });

  it("drop the stored file when Convex won't keep it", async () => {
    const { env, stored } = bindings();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("nope", { status: 500 }));
    expect((await handleFontRoute(upload(await pass(), woff2), env)).status).toBe(502);
    expect(stored.size).toBe(0);
  });

  it("remove a family's files, only ever under the pass's team", async () => {
    const { env, stored } = bindings();
    stored.set("fonts/team1/a.woff2", new Uint8Array(1));
    stored.set("fonts/team2/b.woff2", new Uint8Array(1));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ ok: true, keys: ["fonts/team1/a.woff2", "fonts/team2/b.woff2"] }),
    );
    const request = new Request("https://canvas.test/api/fonts?family=Satoshi", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${await pass()}` },
    });
    expect((await handleFontRoute(request, env)).status).toBe(200);
    expect(Array.from(stored.keys())).toEqual(["fonts/team2/b.woff2"]);
  });
});
