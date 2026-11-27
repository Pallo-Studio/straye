import { auditPage, auditPageSeo, setPageSeo, setSemantics } from "@straye/doc";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { chooseMainHeading, headingCandidates } from "./seo/heading-candidates";
import { LivePageAudit } from "./seo/live-audit";
import { EditorStore } from "./store";

afterEach(() => vi.useRealTimers());

async function fixture() {
  const store = new EditorStore(new Y.Doc(), { readOnly: false });
  const pageId = store.doc.ensurePage();
  const [frameId] = store.doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Page",
        children: [
          { type: "text", name: "Title", text: "An actual title" },
          { type: "frame", name: "Image", styles: { backgroundImage: 'url("https://example.com/photo.png")' } },
          { type: "frame", name: "Hidden", hidden: true, children: [{ type: "text", text: "Hidden title" }] },
        ],
      },
    ],
    { parentId: null, pageId },
  );
  await Promise.resolve();
  if (!frameId) throw new Error("Missing fixture frame");
  return { store, frameId };
}

describe("live page checks", () => {
  it("reduces 100 successive edit and layout pairs from 200 full audits to one settled audit", async () => {
    vi.useFakeTimers();
    const { store, frameId } = await fixture();
    const run = vi.fn(auditPage);
    const live = new LivePageAudit(store, frameId, run);
    const stop = live.start();
    await vi.advanceTimersByTimeAsync(120);
    run.mockClear();
    let previousRevision = `${store.view.docTick}:${store.view.layoutTick}`;
    let baselineCalls = 0;
    const stopBaseline = store.subscribe(() => {
      const revision = `${store.view.docTick}:${store.view.layoutTick}`;
      if (revision === previousRevision) return;
      previousRevision = revision;
      auditPage(store.doc, frameId);
      baselineCalls++;
    });
    for (let i = 0; i < 100; i++) {
      store.edit((doc) => doc.updateStyles(frameId, { left: i }));
      await Promise.resolve();
      store.set({ layoutTick: store.view.layoutTick + 1 });
    }
    expect(baselineCalls).toBe(200);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(120);
    expect(run).toHaveBeenCalledTimes(1);
    stop();
    stopBaseline();
  });

  it("coalesces edits and measured layout, and reuses results during camera and selection changes", async () => {
    vi.useFakeTimers();
    const { store, frameId } = await fixture();
    const run = vi.fn(auditPage);
    const audit = new LivePageAudit(store, frameId, run);
    const stop = audit.start();
    await vi.advanceTimersByTimeAsync(120);
    expect(run).toHaveBeenCalledTimes(1);
    const before = audit.getSnapshot();
    store.set({ camera: { x: 300, y: 150, zoom: 2 }, selection: [frameId] });
    await vi.advanceTimersByTimeAsync(200);
    expect(run).toHaveBeenCalledTimes(1);
    expect(audit.getSnapshot()).toBe(before);

    const [title, image] = store.doc.childIds(frameId) as [string, string];
    store.edit((doc) => setSemantics(doc, [title], { tag: "h1" }));
    await Promise.resolve();
    expect(audit.getSnapshot().updating).toBe(true);
    expect(audit.getSnapshot().result).toBe(before.result);
    await vi.advanceTimersByTimeAsync(40);
    store.edit((doc) => setSemantics(doc, [image], { alt: "The product on a desk" }));
    await Promise.resolve();
    store.set({ layoutTick: store.view.layoutTick + 1 });
    await vi.advanceTimersByTimeAsync(119);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    expect(audit.getSnapshot().updating).toBe(false);
    expect(audit.getSnapshot().result?.findings.map((finding) => finding.rule)).not.toContain("img-alt");
    expect(audit.getSnapshot().result?.findings.map((finding) => finding.rule)).not.toContain("h1-missing");
    expect(audit.getSnapshot().result?.findings.map((finding) => finding.rule)).toContain("title-missing");
    stop();
  });

  it("remeasures layout without a document edit, and cancels pending work when the panel closes", async () => {
    vi.useFakeTimers();
    const { store, frameId } = await fixture();
    const run = vi.fn(auditPage);
    const audit = new LivePageAudit(store, frameId, run);
    const stop = audit.start();
    await vi.advanceTimersByTimeAsync(120);
    store.set({ layoutTick: store.view.layoutTick + 1 });
    await vi.advanceTimersByTimeAsync(120);
    expect(run).toHaveBeenCalledTimes(2);
    store.set({ layoutTick: store.view.layoutTick + 1 });
    stop();
    await vi.advanceTimersByTimeAsync(200);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("never carries another page's result into a new audit session", async () => {
    vi.useFakeTimers();
    const { store, frameId } = await fixture();
    const first = new LivePageAudit(store, frameId);
    const stopFirst = first.start();
    await vi.advanceTimersByTimeAsync(120);
    const second = new LivePageAudit(store, null);
    const stopSecond = second.start();
    expect(second.getSnapshot().result).toBeNull();
    await vi.advanceTimersByTimeAsync(120);
    expect(second.getSnapshot()).toEqual({ result: null, updating: false });
    stopFirst();
    stopSecond();
  });

  it("offers only visible text inside this page, and leaves heading semantics for the user to choose", async () => {
    const { store, frameId } = await fixture();
    const [title] = store.doc.childIds(frameId);
    expect(headingCandidates(store.doc, frameId)).toEqual([{ value: title, label: "An actual title" }]);
    expect(store.doc.node(title as string)?.semantics?.tag).toBeUndefined();
  });

  it("respects current read-only permission when choosing a heading and rejects unrelated layers", async () => {
    const { store, frameId } = await fixture();
    const [title, image] = store.doc.childIds(frameId) as [string, string];
    store.set({ readOnly: true });
    expect(chooseMainHeading(store, frameId, title)).toBe(false);
    expect(store.doc.node(title)?.semantics?.tag).toBeUndefined();
    store.set({ readOnly: false });
    expect(chooseMainHeading(store, frameId, image)).toBe(false);
    expect(chooseMainHeading(store, frameId, title)).toBe(true);
    expect(store.doc.node(title)?.semantics?.tag).toBe("h1");
    expect(store.view.selection).toEqual([title]);
  });

  it("runs identical metadata rules without traversing the page in the SEO dialog", async () => {
    const { store, frameId } = await fixture();
    for (const seo of [{}, { title: "Short", description: "Brief", lang: "en" }]) {
      setPageSeo(store.doc, frameId, seo);
      const frame = store.doc.node(frameId);
      if (!frame) throw new Error("Missing fixture frame");
      const head = auditPageSeo(frame);
      const metadataRules = new Set(head.map((finding) => finding.rule));
      expect(auditPage(store.doc, frameId).findings.filter((finding) => metadataRules.has(finding.rule))).toEqual(head);
      expect(head.every((finding) => finding.nodeId === frameId)).toBe(true);
    }
  });
});
