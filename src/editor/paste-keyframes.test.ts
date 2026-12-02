import { CanvasDoc, presetAnimation, stylesheetsIn } from "@straye/doc";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { pasteContent } from "./clipboard";
import { editorAssetBases } from "./keyframe-assets";
import { changeAnimation } from "./panels/animation-section";
import { keyframesDraftErrors } from "./panels/keyframes-drawer";
import { copiedKeyframesStyle, importPastedKeyframes, skippedKeyframesMessage } from "./paste-keyframes";
import { EditorStore } from "./store";

const PASTED = `<style>
  .card { color: red }
  @keyframes rise { from { opacity: 0; translate: 0 20px } to { opacity: 1; translate: 0 0 } }
  @keyframes leak { from { background: url(https://evil.test/track.png) } }
  @keyframes fade { 0% { opacity: 0; } }
</style>
<div layer-name="Card" style="width: 200px; height: 120px; background: #296ff0; animation: rise 800ms ease-out 100ms both"></div>`;

describe("pasting HTML with keyframes", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("imports safe @keyframes with the layers, lifts inline animation, and reports what it left out", async () => {
    // A paste on the page settles in the next frame; the test has no frames, so it settles at once.
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    store.set({ pageId });
    const notes: string[] = [];
    store.notify = (message) => notes.push(message);
    await pasteContent(store, { html: PASTED, text: "", files: [] });
    // rise came in; leak points elsewhere and stays out; fade is exactly the preset, which already plays it.
    expect(store.doc.keyframes()).toEqual([
      { name: "rise", css: "0% { opacity: 0; translate: 0 20px; }\n100% { opacity: 1; translate: 0 0; }" },
    ]);
    const card = store.doc.childIds(null, pageId).map((id) => store.doc.node(id))[0];
    expect(card?.name).toBe("Card");
    expect(card?.animation).toEqual([
      { name: "rise", duration: 800, delay: 100, easing: "ease-out", fillMode: "both" },
    ]);
    expect(card?.styles.animation).toBeUndefined();
    expect(notes.join(" ")).toMatch(/"leak" weren't pasted: .*assets/);
    // One undo step takes the layers and the keyframes back out together.
    store.undo.undo();
    expect(store.doc.keyframes()).toEqual([]);
    expect(store.doc.childIds(null, pageId)).toEqual([]);
  });

  it("brings in keyframes whose name the file uses for others under a free name, which the pasted layers play", async () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    store.set({ pageId });
    store.doc.setKeyframes("rise", "from { scale: 0.5 }");
    const [own] = store.doc.insertSpecs([{ type: "frame", animation: [{ name: "rise", duration: 300 }] }], {
      parentId: null,
      pageId,
    }) as [string];
    await pasteContent(store, { html: PASTED, text: "", files: [] });
    expect(store.doc.keyframes().map((entry) => [entry.name, entry.css])).toEqual([
      ["rise", "0% { scale: 0.5; }"],
      ["rise-2", "0% { opacity: 0; translate: 0 20px; }\n100% { opacity: 1; translate: 0 0; }"],
    ]);
    const pasted = store.doc.childIds(null, pageId).find((id) => id !== own) as string;
    expect(store.doc.node(pasted)?.animation?.[0]?.name).toBe("rise-2");
    expect(store.doc.node(own)?.animation?.[0]?.name).toBe("rise");
    // Pasted again, the same keyframes land on the same name rather than a third copy.
    await pasteContent(store, { html: PASTED, text: "", files: [] });
    expect(store.doc.keyframes().map((entry) => entry.name)).toEqual(["rise", "rise-2"]);
  });

  it("reads every <style>'s text from raw HTML, which the HTML parser leaves out", () => {
    expect(
      stylesheetsIn('<STYLE type="text/css">a { }</STYLE><div></div><style>@keyframes x { to { opacity: 0 } }'),
    ).toBe("a { }\n@keyframes x { to { opacity: 0 } }");
    expect(stylesheetsIn("<div>no style</div>")).toBe("");
  });

  it("reads many unclosed <style tags in linear time", () => {
    const html = "<style ".repeat(80_000);
    const started = performance.now();
    expect(stylesheetsIn(html)).toBe("");
    expect(stylesheetsIn(`${html}><style>a</style>`)).toBe("<style>a");
    expect(performance.now() - started).toBeLessThan(250);
  });

  it("copies carry the file's own keyframes their layers play, and nothing else", () => {
    const doc = new CanvasDoc();
    const pageId = doc.ensurePage();
    doc.setKeyframes("rise", "from { translate: 0 20px }");
    doc.setKeyframes("unused", "from { opacity: 0 }");
    const [id] = doc.insertSpecs(
      [
        {
          type: "frame",
          children: [{ type: "frame", animation: [presetAnimation("fade"), { name: "rise", duration: 500 }] }],
        },
      ],
      { parentId: null, pageId },
    ) as [string];
    const style = copiedKeyframesStyle(doc, [id]);
    expect(style).toContain("@keyframes rise {");
    expect(style).not.toContain("unused");
    expect(style).not.toContain("@keyframes fade");
    // And a paste into another file reads them back.
    const other = new CanvasDoc();
    expect(importPastedKeyframes(other, style)).toEqual({ imported: ["rise"], renamed: {}, skipped: [] });
    expect(skippedKeyframesMessage({ imported: [], renamed: {}, skipped: [] })).toBeNull();
  });
});

describe("animation section helpers", () => {
  it("switching presets takes the new preset's timing and keeps the trigger and poster", () => {
    const entry = presetAnimation("fade", { trigger: "hover", posterTime: 200, duration: 900 });
    expect(changeAnimation(entry, { name: "spin" })).toEqual({
      ...presetAnimation("spin"),
      trigger: "hover",
      posterTime: 200,
    });
    // Other changes keep the rest; clearing the poster goes back to the end state.
    expect(changeAnimation(entry, { delay: 300 }).duration).toBe(900);
    expect(changeAnimation(entry, { posterTime: undefined }).posterTime).toBeUndefined();
    expect(() => changeAnimation(entry, { easing: "url(x)" })).toThrow(/easing/);
  });

  it("drafts in the Edit CSS drawer show the sanitizer's reasons live", () => {
    expect(keyframesDraftErrors("pop", "from { scale: 0.5 }", false)).toEqual([]);
    expect(keyframesDraftErrors("pop", "from { scale: 0.5 }", true)[0]).toMatch(/already/);
    expect(keyframesDraftErrors("none", "from { scale: 0.5 }", false)[0]).toMatch(/keyword/);
    expect(keyframesDraftErrors("pop", "@import url(x); from { scale: 1 }", false).length).toBeGreaterThan(0);
    expect(keyframesDraftErrors("pop", "", false)[0]).toMatch(/at least one step/);
  });

  it("asset bases come from the asset origin and the site's /assets", () => {
    expect(
      editorAssetBases({ VITE_ASSET_ORIGIN: "https://cdn.example.com/", VITE_CONVEX_SITE_URL: "https://x.site" }),
    ).toEqual(["https://cdn.example.com", "https://x.site/assets"]);
    expect(editorAssetBases({})).toEqual([]);
  });
});

describe("pasting a Spline link", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("says the scene was added once its layer is in, not while it is still being kept", async () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    store.set({ pageId });
    const notes: { message: string; layers: number }[] = [];
    store.notify = (message) => notes.push({ message, layers: store.doc.childIds(null, pageId).length });
    const source = "https://prod.spline.design/6Wq1Q7YGyM-iab9i/scene.splinecode";
    store.room = {
      fileId: "file",
      token: async () => "pass",
      keepSplineScene: async (url) => ({ url: "https://kept.test/scene.splinecode", sourceUrl: url }),
    };
    await pasteContent(store, { html: "", text: source, files: [] });
    expect(notes).toEqual([
      { message: "Fetching the Spline scene", layers: 0 },
      { message: "Added the Spline scene", layers: 1 },
    ]);
  });
});
