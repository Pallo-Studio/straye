import { afterEach, describe, expect, it, vi } from "vitest";
import { type RoomClaims, signRoomToken, verifyRoomToken } from "../../../convex/lib/roomToken";
import { EXPORT_LINK_TTL_MS, exportLinkQuery } from "./export-links";
import { byteRange, handleRoomRoute, type RoomBindings, sniffVideo } from "./rooms";

const SECRET = "room-secret";
const claims = (overrides: Partial<RoomClaims> = {}): RoomClaims => ({
  fileId: "file1",
  userId: "user1",
  name: "Soren",
  role: "editor",
  exp: Date.now() + 60_000,
  ...overrides,
});

describe("room tokens", () => {
  it("verify with the same secret and refuse anything else", async () => {
    const token = await signRoomToken(claims(), SECRET);
    expect(await verifyRoomToken(token, SECRET)).toMatchObject({ fileId: "file1", role: "editor" });
    expect(await verifyRoomToken(token, "other")).toBeNull();
    expect(await verifyRoomToken(`${token}x`, SECRET)).toBeNull();
    const [body, signature] = token.split(".");
    const forged = btoa(JSON.stringify(claims({ role: "admin" }))).replace(/=+$/, "");
    expect(await verifyRoomToken(`${forged}.${signature}`, SECRET)).toBeNull();
    expect(body).not.toBe(forged);
  });

  it("expire", async () => {
    const token = await signRoomToken(claims({ exp: 1000 }), SECRET);
    expect(await verifyRoomToken(token, SECRET, 999)).not.toBeNull();
    expect(await verifyRoomToken(token, SECRET, 1000)).toBeNull();
  });
});

/** Bindings over an in-memory bucket. */
function bindings() {
  const stored = new Map<string, Uint8Array>();
  const env: RoomBindings = {
    ROOM_TOKEN_SECRET: SECRET,
    INTERNAL_API_SECRET: "internal",
    CONVEX_SITE_URL: "https://convex.test",
    FILES: {
      put: async (key: string, value: unknown) => {
        stored.set(key, value as Uint8Array);
        return null as unknown as R2Object;
      },
      get: async () => null,
      head: (async (key: string) => {
        const bytes = stored.get(key);
        return bytes ? ({ size: bytes.byteLength } as R2Object) : null;
      }) as R2Bucket["head"],
      delete: async (key: string | string[]) => {
        for (const k of [key].flat()) stored.delete(k);
      },
      // Two keys a page, so a purge has to come back for more.
      list: (async (options?: R2ListOptions) => {
        const keys = [...stored.keys()].filter((key) => key.startsWith(options?.prefix ?? "")).sort();
        const start = Number(options?.cursor ?? 0);
        const page = keys.slice(start, start + 2);
        const truncated = start + 2 < keys.length;
        return {
          objects: page.map((key) => ({ key })),
          truncated,
          ...(truncated ? { cursor: String(start + 2) } : {}),
          delimitedPrefixes: [],
        };
      }) as unknown as R2Bucket["list"],
    },
  };
  return { env, stored };
}

afterEach(() => vi.restoreAllMocks());

describe("room routes", () => {
  it("refuses a pass for another file, or none", async () => {
    const { env, stored } = bindings();
    const upload = (token?: string) =>
      handleRoomRoute(
        new Request("https://c.test/api/rooms/file1/assets", {
          method: "POST",
          headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "image/png" },
          body: new Uint8Array([1]),
        }),
        env,
      );
    expect((await upload(await signRoomToken(claims({ fileId: "file2" }), SECRET))).status).toBe(401);
    expect((await upload()).status).toBe(401);
    expect(stored.size).toBe(0);
  });

  it("no longer answer what moved to Convex (sockets, versions, search, clones)", async () => {
    const { env } = bindings();
    const token = await signRoomToken(claims(), SECRET);
    const headers = { Authorization: `Bearer ${token}` };
    for (const path of ["shell", "pages/p1", "page-state/p1", "search?q=a", "versions/snapshots%2Ffile1%2Fx.json"])
      expect(
        (await handleRoomRoute(new Request(`https://c.test/api/rooms/file1/${path}`, { headers }), env)).status,
      ).toBe(405);
    for (const path of ["versions", "versions/restore", "clone", "detach"])
      expect(
        (await handleRoomRoute(new Request(`https://c.test/api/rooms/file1/${path}`, { method: "POST", headers }), env))
          .status,
      ).toBe(404);
  });

  it("lets editors upload images and keeps viewers out", async () => {
    const { env, stored } = bindings();
    const upload = async (role: RoomClaims["role"], type = "image/png") =>
      handleRoomRoute(
        new Request("https://c.test/api/rooms/file1/assets", {
          method: "POST",
          headers: { Authorization: `Bearer ${await signRoomToken(claims({ role }), SECRET)}`, "Content-Type": type },
          body: new Uint8Array([1, 2, 3]),
        }),
        env,
      );
    const ok = await upload("editor");
    expect(ok.status).toBe(200);
    const { url } = (await ok.json()) as { url: string };
    expect(url).toMatch(/^\/api\/assets\/assets\/file1\/[a-f0-9]{24}\.png$/);
    expect(stored.size).toBe(1);
    expect((await upload("viewer")).status).toBe(403);
    expect((await upload("admin", "text/html")).status).toBe(415);
  });

  it("swaps thumbnails and deletes the one Convex no longer uses", async () => {
    const { env, stored } = bindings();
    stored.set("thumbnails/file1/old.webp", new Uint8Array([0]));
    const convex = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ ok: true, previous: "thumbnails/file1/old.webp" }));
    const response = await handleRoomRoute(
      new Request("https://c.test/api/rooms/file1/thumbnail", {
        method: "POST",
        headers: { Authorization: `Bearer ${await signRoomToken(claims(), SECRET)}`, "Content-Type": "image/webp" },
        body: new Uint8Array([1]),
      }),
      env,
    );
    expect(response.status).toBe(200);
    expect(convex.mock.calls[0]?.[0]).toBe("https://convex.test/rooms/thumbnail");
    expect(Array.from(stored.keys())).toEqual([expect.stringMatching(/^thumbnails\/file1\/[a-f0-9]{24}\.webp$/)]);
  });

  it("serve an export only through its signed link, until it expires, and uploads to anyone with the key", async () => {
    const { env } = bindings();
    const key = "exports/file1/0123456789abcdef01234567.pdf";
    const upload = "assets/file1/0123456789abcdef01234567.png";
    env.FILES.get = (async (asked: string) =>
      asked === key || asked === upload
        ? ({ body: "bytes", httpEtag: '"e"', writeHttpMetadata: () => {} } as unknown as R2ObjectBody)
        : null) as typeof env.FILES.get;
    const get = (query: string, path = key) =>
      handleRoomRoute(new Request(`https://c.test/api/assets/${path}${query}`), env);
    const signed = await exportLinkQuery(key, SECRET);
    expect((await get(`?${signed}`)).status).toBe(200);
    expect((await get("")).status).toBe(403);
    expect((await get(`?${signed}x`)).status).toBe(403);
    // A link for one export doesn't open another, and an hour later it opens nothing.
    expect((await get(`?${await exportLinkQuery("exports/file1/aaaaaaaaaaaaaaaaaaaaaaaa.pdf", SECRET)}`)).status).toBe(
      403,
    );
    expect((await get(`?${await exportLinkQuery(key, SECRET, Date.now() - EXPORT_LINK_TTL_MS - 1)}`)).status).toBe(403);
    expect((await get("", upload)).status).toBe(200);
  });

  it("only serves well-formed asset keys", async () => {
    const { env } = bindings();
    expect((await handleRoomRoute(new Request("https://c.test/api/assets/../../secret"), env)).status).toBe(404);
  });
});

describe("internal file routes", () => {
  const post = (path: string, body: unknown, secret = "internal") =>
    new Request(`https://c.test/api/internal/files/${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  it("purge every object a deleted file owns in R2, and nothing of other files", async () => {
    const { env, stored } = bindings();
    for (const key of [
      "assets/file1/a.png",
      "assets/file1/b.png",
      "assets/file1/c.png",
      "thumbnails/file1/t.webp",
      "libraries/file1/l.json",
      "exports/file1/0123456789abcdef01234567.pdf",
      "assets/file10/keep.png",
      "assets/file2/keep.png",
    ]) {
      stored.set(key, new Uint8Array([1]));
    }
    const response = await handleRoomRoute(post("purge", { fileId: "file1" }), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, objects: 6, room: false });
    expect([...stored.keys()].sort()).toEqual(["assets/file10/keep.png", "assets/file2/keep.png"]);
  });

  it("draw a file's thumbnail for the backfill from what Convex says its first page shows", async () => {
    const { env } = bindings();
    // Without Browser Rendering there is nothing to draw with.
    const skipped = await handleRoomRoute(post("thumbnail", { fileId: "file1" }), env);
    expect(await skipped.json()).toMatchObject({ ok: false, skipped: expect.stringMatching(/BROWSER/) });
    env.BROWSER = { fetch: async () => new Response("no") } as unknown as Fetcher;
    const convex = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ ok: true, result: null }));
    const empty = await handleRoomRoute(post("thumbnail", { fileId: "file1" }), env);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({ ok: false, skipped: expect.stringMatching(/nothing to draw/) });
    expect(convex.mock.calls[0]?.[0]).toBe("https://convex.test/docs/op");
    expect(JSON.parse(String(convex.mock.calls[0]?.[1]?.body))).toEqual({
      fileId: "file1",
      op: "thumbnailTarget",
      args: {},
    });
    expect((await handleRoomRoute(post("thumbnail", { fileId: "file1" }, "wrong"), env)).status).toBe(401);
  });

  it("no longer close visitors' sockets (Convex's queries cut them off)", async () => {
    const { env } = bindings();
    expect((await handleRoomRoute(post("close-visitors", { fileId: "file1" }), env)).status).toBe(404);
  });

  it("answer only Convex", async () => {
    const { env, stored } = bindings();
    stored.set("assets/file1/a.png", new Uint8Array([1]));
    expect((await handleRoomRoute(post("purge", { fileId: "file1" }, "wrong"), env)).status).toBe(401);
    expect((await handleRoomRoute(post("purge", { fileId: "../x" }), env)).status).toBe(400);
    expect((await handleRoomRoute(post("other", { fileId: "file1" }), env)).status).toBe(404);
    expect(stored.size).toBe(1);
  });
});

describe("internal team routes", () => {
  it("delete a deleted team's uploaded fonts, only with the internal secret", async () => {
    const { env, stored } = bindings();
    for (const key of ["fonts/team1/a.woff2", "fonts/team1/b.ttf", "fonts/team10/keep.woff2", "assets/team1/x.png"])
      stored.set(key, new Uint8Array([1]));
    const post = (body: unknown, secret = "internal") =>
      handleRoomRoute(
        new Request("https://c.test/api/internal/teams/purge-fonts", {
          method: "POST",
          headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        env,
      );
    expect((await post({ teamId: "team1" }, "wrong")).status).toBe(401);
    expect((await post({ teamId: "../x" })).status).toBe(400);
    const ok = await post({ teamId: "team1" });
    expect(await ok.json()).toEqual({ ok: true, objects: 2, room: false });
    expect([...stored.keys()].sort()).toEqual(["assets/team1/x.png", "fonts/team10/keep.woff2"]);
  });
});

describe("video uploads", () => {
  const mp4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 1, 2, 3, 4]);
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
  const upload = async (env: RoomBindings, type: string, body: Uint8Array<ArrayBuffer>, length?: number) =>
    handleRoomRoute(
      new Request("https://c.test/api/rooms/file1/assets", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await signRoomToken(claims(), SECRET)}`,
          "Content-Type": type,
          ...(length ? { "Content-Length": String(length) } : {}),
        },
        body,
      }),
      env,
    );

  it("takes MP4 and WebM that are what they claim", async () => {
    const { env, stored } = bindings();
    const ok = await upload(env, "video/mp4", mp4);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { url: string }).url).toMatch(/^\/api\/assets\/assets\/file1\/[a-f0-9]{24}\.mp4$/);
    expect((await upload(env, "video/webm", webm)).status).toBe(200);
    expect((await upload(env, "video/mp4", webm)).status).toBe(415);
    expect((await upload(env, "video/quicktime", mp4)).status).toBe(415);
    expect(stored.size).toBe(2);
  });

  it("refuses clips over 50 MB before reading them", async () => {
    const { env } = bindings();
    const response = await upload(env, "video/mp4", mp4, 51 * 1024 * 1024);
    expect(response.status).toBe(413);
    expect(((await response.json()) as { error: string }).error).toBe("Videos can be up to 50 MB.");
  });

  it("sniffs containers", () => {
    expect(sniffVideo("video/mp4", mp4)).toBe(true);
    expect(sniffVideo("video/webm", webm)).toBe(true);
    expect(sniffVideo("video/webm", mp4)).toBe(false);
  });

  it("reads byte ranges", () => {
    expect(byteRange("bytes=0-", 100)).toEqual({ offset: 0, length: 100 });
    expect(byteRange("bytes=10-19", 100)).toEqual({ offset: 10, length: 10 });
    expect(byteRange("bytes=-30", 100)).toEqual({ offset: 70, length: 30 });
    expect(byteRange("bytes=90-500", 100)).toEqual({ offset: 90, length: 10 });
    expect(byteRange("bytes=200-", 100)).toBe("unsatisfiable");
    expect(byteRange("bytes=0-1,4-5", 100)).toBeNull();
    expect(byteRange(null, 100)).toBeNull();
  });

  it("serves a clip's byte range as partial content", async () => {
    const { env, stored } = bindings();
    const key = "assets/file1/0123456789abcdef01234567.mp4";
    stored.set(key, new Uint8Array(100));
    let asked: R2GetOptions | undefined;
    env.FILES.get = (async (_key: string, options?: R2GetOptions) => {
      asked = options;
      return {
        body: "bytes",
        size: 100,
        httpEtag: '"e"',
        writeHttpMetadata: (headers: Headers) => headers.set("Content-Type", "video/mp4"),
      } as unknown as R2ObjectBody;
    }) as typeof env.FILES.get;
    const response = await handleRoomRoute(
      new Request(`https://c.test/api/assets/${key}`, { headers: { Range: "bytes=10-19" } }),
      env,
    );
    expect(response.status).toBe(206);
    expect(asked).toEqual({ range: { offset: 10, length: 10 } });
    expect(response.headers.get("Content-Range")).toBe("bytes 10-19/100");
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    const whole = await handleRoomRoute(new Request(`https://c.test/api/assets/${key}`), env);
    expect(whole.status).toBe(200);
    const past = await handleRoomRoute(
      new Request(`https://c.test/api/assets/${key}`, { headers: { Range: "bytes=500-" } }),
      env,
    );
    expect(past.status).toBe(416);
  });
});
