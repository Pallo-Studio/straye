import { isManifest, type PageSnapshot, pageSnapshotKey, type ShellSnapshot } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { buildManifest, manifestHash, type PageVersion, savePageVersion } from "./version-manifest";

const page = (pageId: string, name = "Hero"): PageSnapshot => ({
  format: 2,
  pageId,
  nodes: [
    {
      id: `${pageId}-a`,
      type: "frame",
      parentId: null,
      pageId,
      index: "a0",
      name,
      styles: {},
      locked: false,
      hidden: false,
    },
  ],
});

const shell: ShellSnapshot = {
  format: 2,
  pages: [
    { id: "p1", name: "Home", background: "" },
    { id: "p2", name: "About", background: "" },
  ],
  tokens: [],
  mains: {},
  pageMeta: {},
};

/** An R2 stand-in: what was put, and how often it was asked about. */
function bucket() {
  const objects = new Map<string, Uint8Array>();
  let heads = 0;
  return {
    objects,
    heads: () => heads,
    exists: async (key: string) => {
      heads++;
      return objects.has(key);
    },
    put: async (key: string, body: Uint8Array) => {
      objects.set(key, body);
    },
  };
}

describe("a page's part of a version", () => {
  it("is written once per content, keyed by its hash", async () => {
    const r2 = bucket();
    const first = await savePageVersion("file1", page("p1"), { lastKey: null, ...r2 });
    expect(first.written).toBe(true);
    expect(first.key).toBe(await pageSnapshotKey("file1", page("p1")));
    expect(first.key).toMatch(/^snapshots\/file1\/pages\/p1\/[a-f0-9]{64}\.json$/);
    expect(JSON.parse(new TextDecoder().decode(r2.objects.get(first.key)))).toEqual(page("p1"));
    expect(first.bytes).toBe(r2.objects.get(first.key)?.byteLength);
  });

  it("reuses the last key without asking R2, and an existing key without writing", async () => {
    const r2 = bucket();
    const first = await savePageVersion("file1", page("p1"), { lastKey: null, ...r2 });
    const asked = r2.heads();
    expect(await savePageVersion("file1", page("p1"), { lastKey: first.key, ...r2 })).toEqual({
      key: first.key,
      bytes: 0,
      written: false,
    });
    expect(r2.heads()).toBe(asked);
    // A room that lost its memory of the last key still finds it stored.
    expect((await savePageVersion("file1", page("p1"), { lastKey: null, ...r2 })).written).toBe(false);
    expect(r2.objects.size).toBe(1);
    // Changed content is a new key.
    const changed = await savePageVersion("file1", page("p1", "Hero 2"), { lastKey: first.key, ...r2 });
    expect(changed.written).toBe(true);
    expect(changed.key).not.toBe(first.key);
  });
});

describe("a version manifest", () => {
  it("asks each page for its part one at a time, in page order", async () => {
    let running = 0;
    let most = 0;
    const order: string[] = [];
    const { manifest, bytes, written } = await buildManifest(shell, async (pageId): Promise<PageVersion> => {
      running++;
      most = Math.max(most, running);
      order.push(pageId);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return { key: `k-${pageId}`, bytes: pageId === "p1" ? 10 : 0, written: pageId === "p1" };
    });
    expect(most).toBe(1);
    expect(order).toEqual(["p1", "p2"]);
    expect(isManifest(manifest)).toBe(true);
    expect(manifest.pageKeys).toEqual({ p1: "k-p1", p2: "k-p2" });
    expect({ bytes, written }).toEqual({ bytes: 10, written: 1 });
  });

  it("keeps an unchanged page's key from one version to the next, and hashes the same when nothing changed", async () => {
    const r2 = bucket();
    const last = new Map<string, string>();
    const pages = new Map([
      ["p1", page("p1")],
      ["p2", page("p2")],
    ]);
    const version = () =>
      buildManifest(shell, async (pageId) => {
        const saved = await savePageVersion("file1", pages.get(pageId) as PageSnapshot, {
          lastKey: last.get(pageId) ?? null,
          ...r2,
        });
        last.set(pageId, saved.key);
        return saved;
      });
    const one = await version();
    pages.set("p2", page("p2", "Team"));
    const two = await version();
    expect(two.manifest.pageKeys.p1).toBe(one.manifest.pageKeys.p1);
    expect(two.manifest.pageKeys.p2).not.toBe(one.manifest.pageKeys.p2);
    expect(two.written).toBe(1);
    expect(r2.objects.size).toBe(3);
    const three = await version();
    expect(three.written).toBe(0);
    const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    expect(await manifestHash(encode(three.manifest))).toBe(await manifestHash(encode(two.manifest)));
    expect(await manifestHash(encode(one.manifest))).not.toBe(await manifestHash(encode(two.manifest)));
  });
});
