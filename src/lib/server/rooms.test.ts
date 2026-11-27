import { afterEach, describe, expect, it, vi } from "vitest";
import { type RoomClaims, signRoomToken, verifyRenewal, verifyRoomToken } from "../../../convex/lib/roomToken";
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

  it("renew an open socket only for its own file and person, taking the new role", async () => {
    const socket = { fileId: "file1", userId: "user1" };
    const demoted = await signRoomToken(claims({ role: "viewer" }), SECRET);
    expect(await verifyRenewal(demoted, SECRET, socket)).toMatchObject({ role: "viewer" });
    expect(await verifyRenewal(await signRoomToken(claims({ userId: "user2" }), SECRET), SECRET, socket)).toBeNull();
    expect(await verifyRenewal(await signRoomToken(claims({ fileId: "file2" }), SECRET), SECRET, socket)).toBeNull();
    expect(await verifyRenewal(await signRoomToken(claims({ exp: 1000 }), SECRET), SECRET, socket)).toBeNull();
    expect(await verifyRenewal(demoted, "other", socket)).toBeNull();
    // Link visitors get a new anonymous id with each pass.
    const visitor = await signRoomToken(claims({ userId: "anon:b", role: "viewer" }), SECRET);
    expect(await verifyRenewal(visitor, SECRET, { fileId: "file1", userId: "anon:a" })).not.toBeNull();
    expect(await verifyRenewal(visitor, SECRET, socket)).toBeNull();
  });
});

/** Bindings whose shell and page room namespace records which room each call reached. */
function bindings() {
  const stored = new Map<string, Uint8Array>();
  const reached: { room: string; call: string; args: unknown[] }[] = [];
  const answers: Record<string, (...args: unknown[]) => unknown> = {
    fetch: () => new Response("upgraded", { status: 200 }),
    cloneFrom: () => true,
    closeVisitors: () => 2,
    search: () => [{ nodeId: "n1", pageId: "p2", name: "Hero", text: "" }],
    outline: () => ({ pages: [{ id: "p1" }] }),
  };
  const namespace = {
    idFromName: (name: string) => name as unknown as DurableObjectId,
    get: (id: DurableObjectId) =>
      new Proxy(
        {},
        {
          get:
            (_target, call: string) =>
            async (...args: unknown[]) => {
              reached.push({ room: String(id), call, args });
              return answers[call]?.(...args);
            },
        },
      ) as unknown as DurableObjectStub,
  };
  const env: RoomBindings = {
    ROOM_TOKEN_SECRET: SECRET,
    INTERNAL_API_SECRET: "internal",
    CONVEX_SITE_URL: "https://convex.test",
    FILE_SHELL: namespace,
    PAGE_ROOM: namespace,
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
  return { env, stored, reached, answers };
}

const socket = async (path: string, overrides: Partial<RoomClaims> = {}, upgrade = true) =>
  new Request(
    `https://c.test/api/rooms/file1/${path}${path.includes("?") ? "&" : "?"}token=${await signRoomToken(claims(overrides), SECRET)}`,
    { headers: upgrade ? { Upgrade: "websocket" } : {} },
  );

afterEach(() => vi.restoreAllMocks());

describe("room routes", () => {
  it("passes a valid socket request to the file's shell with who it is", async () => {
    const { env, reached } = bindings();
    const exp = Date.now() + 60_000;
    const response = await handleRoomRoute(await socket("shell", { role: "viewer", exp }), env);
    expect(response.status).toBe(200);
    const forwarded = reached[0]?.args[0] as Request;
    expect(forwarded.headers.get("X-Room-Role")).toBe("viewer");
    expect(forwarded.headers.get("X-Room-User")).toBe("user1");
    // The room closes the socket when this runs out, unless the browser renews the pass over it.
    expect(forwarded.headers.get("X-Room-Expires")).toBe(String(exp));
  });

  it("refuses a token for another file, or none", async () => {
    const { env, reached } = bindings();
    expect((await handleRoomRoute(await socket("shell", { fileId: "file2" }), env)).status).toBe(401);
    const headers = { Upgrade: "websocket" };
    expect((await handleRoomRoute(new Request("https://c.test/api/rooms/file1/shell", { headers }), env)).status).toBe(
      401,
    );
    expect(reached).toHaveLength(0);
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

describe("version routes", () => {
  it("serve a file's own versions to anyone in it, and nothing else", async () => {
    const { env } = bindings();
    const objects = new Map([["snapshots/file1/1-0123456789abcdef.json", '{"format":1}']]);
    env.FILES.get = (async (key: string) => {
      const value = objects.get(key);
      return value === undefined ? null : ({ body: value } as unknown as R2ObjectBody);
    }) as typeof env.FILES.get;
    const read = async (key: string, fileId = "file1") =>
      handleRoomRoute(
        new Request(`https://c.test/api/rooms/file1/versions/${encodeURIComponent(key)}`, {
          headers: { Authorization: `Bearer ${await signRoomToken(claims({ role: "viewer", fileId }), SECRET)}` },
        }),
        env,
      );
    const ok = await read("snapshots/file1/1-0123456789abcdef.json");
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('{"format":1}');
    expect((await read("snapshots/file2/1-0123456789abcdef.json")).status).toBe(404);
    expect((await read("assets/file1/0123456789abcdef01234567.png")).status).toBe(404);
    expect((await read("snapshots/file1/1-0123456789abcdef.json", "file2")).status).toBe(401);
  });

  it("let editors name a version through the file's shell, not viewers", async () => {
    const { env, reached } = bindings();
    const name = async (role: RoomClaims["role"]) =>
      handleRoomRoute(
        new Request("https://c.test/api/rooms/file1/versions", {
          method: "POST",
          headers: { Authorization: `Bearer ${await signRoomToken(claims({ role }), SECRET)}` },
          body: JSON.stringify({ name: "Client review" }),
        }),
        env,
      );
    expect((await name("viewer")).status).toBe(403);
    expect((await name("editor")).status).toBe(200);
    expect(reached[0]?.room).toBe("shell:file1");
    const forwarded = reached[0]?.args[0] as Request;
    expect(new URL(forwarded.url).pathname).toBe("/versions");
    expect(forwarded.headers.get("X-Room-User")).toBe("user1");
    expect(await forwarded.json()).toEqual({ name: "Client review" });
  });
});

describe("internal file routes", () => {
  const post = (path: string, body: unknown, secret = "internal") =>
    new Request(`https://c.test/api/internal/files/${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  it("purge every object a deleted file owns and wipe its shell, and nothing of other files", async () => {
    const { env, stored, reached } = bindings();
    for (const key of [
      "assets/file1/a.png",
      "assets/file1/b.png",
      "assets/file1/c.png",
      "thumbnails/file1/t.webp",
      "snapshots/file1/1-0123456789abcdef.json",
      "exports/file1/0123456789abcdef01234567.pdf",
      "assets/file10/keep.png",
      "assets/file2/keep.png",
    ]) {
      stored.set(key, new Uint8Array([1]));
    }
    const response = await handleRoomRoute(post("purge", { fileId: "file1" }), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, objects: 6, room: true });
    expect([...stored.keys()].sort()).toEqual(["assets/file10/keep.png", "assets/file2/keep.png"]);
    expect(reached).toEqual([{ room: "shell:file1", call: "purge", args: [] }]);
  });

  it("have a file's first page room draw its thumbnail through the site the request came to, for the backfill", async () => {
    const { env, answers } = bindings();
    const captures: [string, string][] = [];
    answers.captureThumbnail = (ref, origin) => {
      const { fileId } = ref as { fileId: string };
      captures.push([fileId, origin as string]);
      return fileId === "file1" ? { ok: true, key: "thumbnails/file1/k.webp" } : { ok: false, error: "boom" };
    };
    const drawn = await handleRoomRoute(post("thumbnail", { fileId: "file1" }), env);
    expect(drawn.status).toBe(200);
    expect(await drawn.json()).toEqual({ ok: true, key: "thumbnails/file1/k.webp" });
    expect((await handleRoomRoute(post("thumbnail", { fileId: "file2" }), env)).status).toBe(502);
    expect((await handleRoomRoute(post("thumbnail", { fileId: "file1" }, "wrong"), env)).status).toBe(401);
    expect(captures).toEqual([
      ["file1", "https://c.test"],
      ["file2", "https://c.test"],
    ]);
  });

  it("close a file's visitors through its shell", async () => {
    const { env, reached } = bindings();
    const closed = await handleRoomRoute(post("close-visitors", { fileId: "file1" }), env);
    expect(await closed.json()).toEqual({ ok: true, closed: 2 });
    expect(reached).toEqual([{ room: "shell:file1", call: "closeVisitors", args: [] }]);
  });

  it("answer only Convex", async () => {
    const { env, reached } = bindings();
    expect((await handleRoomRoute(post("purge", { fileId: "file1" }, "wrong"), env)).status).toBe(401);
    expect((await handleRoomRoute(post("purge", { fileId: "../x" }), env)).status).toBe(400);
    expect((await handleRoomRoute(post("other", { fileId: "file1" }), env)).status).toBe(404);
    expect(reached).toHaveLength(0);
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

describe("shell and page routes", () => {
  it("open a file's shell, tagged with the page the browser has open, and its page rooms", async () => {
    const { env, reached } = bindings();
    expect((await handleRoomRoute(await socket("shell?page=p1"), env)).status).toBe(200);
    expect((await handleRoomRoute(await socket("pages/p2"), env)).status).toBe(200);
    expect(reached.map((entry) => entry.room)).toEqual(["shell:file1", "page:file1:p2"]);
    const [shell, page] = reached.map((entry) => entry.args[0] as Request);
    expect(shell?.headers.get("X-Room-Page")).toBe("p1");
    expect(shell?.headers.get("X-Room-File")).toBe("file1");
    expect(page?.headers.get("X-Room-Page")).toBe("p2");
    expect(page?.headers.get("X-Room-User")).toBe("user1");
  });

  it("refuse a bad page, no pass and no upgrade", async () => {
    const { env, reached } = bindings();
    expect((await handleRoomRoute(await socket("pages/a.b"), env)).status).toBe(404);
    expect((await handleRoomRoute(await socket("shell", {}, false), env)).status).toBe(426);
    const bare = new Request(`https://c.test/api/rooms/file1?token=${await signRoomToken(claims(), SECRET)}`, {
      headers: { Upgrade: "websocket" },
    });
    expect((await handleRoomRoute(bare, env)).status).toBe(404);
    const anonymous = new Request("https://c.test/api/rooms/file1/shell", { headers: { Upgrade: "websocket" } });
    expect((await handleRoomRoute(anonymous, env)).status).toBe(401);
    expect(reached).toHaveLength(0);
  });

  it("search a file through its shell", async () => {
    const { env, reached } = bindings();
    const search = async (query: string) =>
      handleRoomRoute(
        new Request(`https://c.test/api/rooms/file1/search?q=${encodeURIComponent(query)}&limit=20`, {
          headers: { Authorization: `Bearer ${await signRoomToken(claims(), SECRET)}` },
        }),
        env,
      );
    const found = await search(" hero ");
    expect(await found.json()).toEqual({ ok: true, hits: [{ nodeId: "n1", pageId: "p2", name: "Hero", text: "" }] });
    expect(reached).toEqual([{ room: "shell:file1", call: "search", args: ["file1", "hero", 20] }]);
    expect(await (await search("")).json()).toEqual({ ok: true, hits: [] });
    expect(reached).toHaveLength(1);
  });

  it("name a file's versions through its shell, preview its manifest a page at a time, and restore on the server", async () => {
    const { env, reached } = bindings();
    const named = await handleRoomRoute(
      new Request("https://c.test/api/rooms/file1/versions", {
        method: "POST",
        headers: { Authorization: `Bearer ${await signRoomToken(claims(), SECRET)}` },
        body: JSON.stringify({ name: "Review" }),
      }),
      env,
    );
    expect(named.status).toBe(200);
    expect(reached[0]?.room).toBe("shell:file1");
    const forwarded = reached[0]?.args[0] as Request;
    expect(new URL(forwarded.url).pathname).toBe("/versions");

    const manifest = { format: 2, pages: [{ id: "p2" }], pageKeys: { p2: "snapshots/file1/pages/p2/abc.json" } };
    const page = { format: 2, pageId: "p2", nodes: [] };
    const read: string[] = [];
    env.FILES.get = (async (key: string) => {
      read.push(key);
      const body = key.includes("/pages/") ? page : manifest;
      return {
        customMetadata: key.includes("/pages/") ? {} : { format: "2" },
        body: new Response(JSON.stringify(body)).body,
        json: async () => body,
      } as unknown as R2ObjectBody;
    }) as typeof env.FILES.get;
    const auth = { Authorization: `Bearer ${await signRoomToken(claims(), SECRET)}` };
    const at = `https://c.test/api/rooms/file1/versions/${encodeURIComponent("snapshots/file1/1-0123456789abcdef.json")}`;
    const preview = await handleRoomRoute(new Request(at, { headers: auth }), env);
    expect(preview.status).toBe(200);
    expect(await preview.json()).toEqual(manifest);
    const onePage = await handleRoomRoute(new Request(`${at}?page=p2`, { headers: auth }), env);
    expect(await onePage.json()).toEqual(page);
    expect(read).toEqual([
      "snapshots/file1/1-0123456789abcdef.json",
      "snapshots/file1/1-0123456789abcdef.json",
      "snapshots/file1/pages/p2/abc.json",
    ]);
    const missing = await handleRoomRoute(new Request(`${at}?page=p9`, { headers: auth }), env);
    expect(missing.status).toBe(404);

    const restored = await handleRoomRoute(
      new Request("https://c.test/api/rooms/file1/versions/restore", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ key: "snapshots/file1/1-0123456789abcdef.json" }),
      }),
      env,
    );
    expect(restored.status).toBe(200);
    expect(reached.at(-1)).toEqual({
      room: "shell:file1",
      call: "restoreVersion",
      args: ["file1", "snapshots/file1/1-0123456789abcdef.json", "user1"],
    });
  });

  it("fill a duplicate through the copy's shell, only with passes to both, for the same person", async () => {
    const { env, reached } = bindings();
    const clone = async (copy: Partial<RoomClaims>, from: Partial<RoomClaims> | null) =>
      handleRoomRoute(
        new Request("https://c.test/api/rooms/copy1/clone", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${await signRoomToken(claims({ fileId: "copy1", ...copy }), SECRET)}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(from ? { from: await signRoomToken(claims(from), SECRET) } : {}),
        }),
        env,
      );
    const ok = await clone({}, { role: "viewer" });
    expect(await ok.json()).toEqual({ ok: true, loaded: true });
    expect(reached).toEqual([{ room: "shell:copy1", call: "cloneFrom", args: ["copy1", "file1"] }]);
    expect((await clone({ role: "viewer" }, {})).status).toBe(403);
    expect((await clone({}, null)).status).toBe(401);
    expect((await clone({}, { userId: "someone-else" })).status).toBe(401);
    expect((await clone({}, { fileId: "copy1" })).status).toBe(400);
    expect(reached).toHaveLength(1);
  });
});
