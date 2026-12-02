import { describe, expect, it } from "vitest";
import { componentCode } from "./component-code";
import { createComponent, createInstance, resetOverrides } from "./component-ops";
import { CanvasDoc } from "./doc";
import { effectiveStyles, toHtml, toJsx } from "./export";
import { htmlToSpecs } from "./html";
import { renderDocumentHtml, renderStyle } from "./render";
import { docFromSnapshot, toSnapshot } from "./snapshot";
import { toTailwindJsx } from "./tailwind";
import {
  formatVideoTime,
  normalizeVideoFill,
  parseVideoTime,
  playableClip,
  type VideoFill,
  videoFitRect,
  videoJsx,
  videoLayerStyle,
  videoTimeAt,
} from "./video";

const SRC = "/api/assets/assets/file1/0123456789abcdef01234567.mp4";
const POSTER = "/api/assets/assets/file1/89abcdef0123456789abcdef.webp";

function fill(extra: Partial<VideoFill> = {}): VideoFill {
  return normalizeVideoFill({ src: SRC, poster: POSTER, name: "hero.mp4", duration: 8, ...extra });
}

function docWithVideo(video: VideoFill = fill()) {
  const doc = new CanvasDoc();
  const pageId = doc.createPage("Page 1");
  const id = doc.createNode(
    { type: "frame", name: "Hero", styles: { width: 640, height: 360 }, video },
    { parentId: null, pageId },
  );
  return { doc, id, pageId };
}

describe("video fill model", () => {
  it("fills in defaults and keeps what it is given", () => {
    const video = normalizeVideoFill({ src: SRC });
    expect(video).toEqual({ src: SRC, fit: "cover", loop: true, muted: true, autoplay: true, speed: 1, start: 0 });
    expect(normalizeVideoFill({ src: SRC, fit: "contain", loop: "false", speed: "1.5", start: 2 })).toMatchObject({
      fit: "contain",
      loop: false,
      speed: 1.5,
      start: 2,
    });
  });

  it("says what to fix", () => {
    expect(() => normalizeVideoFill({})).toThrow(/src is a URL/);
    expect(() => normalizeVideoFill({ src: "http://example.com/a.mp4" })).toThrow(/https URL/);
    expect(() => normalizeVideoFill({ src: SRC, fit: "stretch" })).toThrow(/cover, contain, fill/);
    expect(() => normalizeVideoFill({ src: SRC, speed: 9 })).toThrow(/0.1 to 4/);
    expect(() => normalizeVideoFill({ src: SRC, start: -1 })).toThrow(/0 or more/);
    expect(() => normalizeVideoFill({ src: SRC, volume: 1 })).toThrow(/no "volume"/);
    expect(() => normalizeVideoFill({ src: SRC, duration: 4, start: 5 })).toThrow(/past the end/);
  });

  it("takes an upload's full address back to its path", () => {
    expect(
      normalizeVideoFill({ src: `http://localhost:5177${SRC}`, poster: `https://app.straye.dev${POSTER}` }),
    ).toMatchObject({
      src: SRC,
      poster: POSTER,
    });
  });

  it("clamps the export frame to the clip", () => {
    expect(fill({ frame: 30 }).frame).toBe(8);
  });

  it("works out playback time with speed, start and looping", () => {
    const video = { start: 2, speed: 2, loop: true, duration: 8 };
    expect(videoTimeAt(video, 0)).toBe(2);
    expect(videoTimeAt(video, 1)).toBe(4);
    // 6 seconds of clip after the start, so 4 seconds at 2x wraps back to the start.
    expect(videoTimeAt(video, 3)).toBe(2);
    expect(videoTimeAt(video, 3.5)).toBe(3);
    expect(videoTimeAt({ ...video, loop: false }, 10)).toBe(8);
    expect(videoTimeAt({ start: 1, speed: 0.5, loop: true }, 4)).toBe(3);
  });

  it("formats and reads times", () => {
    expect(formatVideoTime(4)).toBe("0:04");
    expect(formatVideoTime(65.5)).toBe("1:05.5");
    expect(parseVideoTime("1:05")).toBe(65);
    expect(parseVideoTime("4.5s")).toBe(4.5);
    expect(parseVideoTime("soon")).toBeNull();
  });

  it("fits a frame into a box like object-fit", () => {
    const source = { width: 1920, height: 1080 };
    // A square box crops the middle of a wide clip under cover...
    expect(videoFitRect(source, { width: 100, height: 100 }, "cover")).toEqual({
      sx: 420,
      sy: 0,
      sw: 1080,
      sh: 1080,
      dx: 0,
      dy: 0,
      dw: 100,
      dh: 100,
    });
    // ...and letterboxes it under contain.
    const contain = videoFitRect(source, { width: 100, height: 100 }, "contain");
    expect(contain.dw).toBe(100);
    expect(contain.dh).toBeCloseTo(56.25);
    expect(contain.dy).toBeCloseTo(21.875);
    expect(videoFitRect(source, { width: 10, height: 30 }, "fill")).toMatchObject({ dw: 10, dh: 30, sw: 1920 });
  });

  it("draws on a layer behind the children, fitted", () => {
    expect(videoLayerStyle({ fit: "contain" })).toMatchObject({ objectFit: "contain", zIndex: "-1", inset: "0" });
  });
});

describe("video fills in the doc", () => {
  it("stores, reads, copies and removes a fill", () => {
    const { doc, id } = docWithVideo();
    expect(doc.node(id)?.video).toMatchObject({ src: SRC, poster: POSTER, fit: "cover" });
    const copy = doc.duplicateNodes([id]).ids[0] as string;
    expect(doc.node(copy)?.video?.src).toBe(SRC);
    doc.setVideo([id], null);
    expect(doc.node(id)?.video).toBeUndefined();
  });

  it("never puts one on text", () => {
    const { doc, pageId } = docWithVideo();
    const text = doc.createNode({ type: "text", text: "Hi" }, { parentId: null, pageId });
    doc.setVideo([text], fill());
    expect(doc.node(text)?.video).toBeUndefined();
  });

  it("isolates the node so the layer sits above its background and under its children", () => {
    const { doc, id } = docWithVideo();
    const node = doc.requireNode(id);
    expect(renderStyle(node).isolation).toBe("isolate");
    expect(effectiveStyles(doc, node, { topLevel: "export" })).toMatchObject({
      position: "relative",
      isolation: "isolate",
    });
  });

  it("shows the poster on the render page", () => {
    const { doc, id } = docWithVideo();
    const html = renderDocumentHtml(doc, [id]);
    expect(html).toContain(`<img data-video-layer alt="" src="${POSTER}"`);
    expect(html).toContain("object-fit: cover");
  });

  it("holds the clip at its export frame on the render page when there is no poster", () => {
    const { doc, id } = docWithVideo(normalizeVideoFill({ src: SRC, frame: 3 }));
    expect(renderDocumentHtml(doc, [id])).toContain(`src="${SRC}#t=3"`);
  });

  it("round-trips through HTML with data-video", () => {
    const { doc, id } = docWithVideo(fill({ speed: 1.5, fit: "contain" }));
    const html = toHtml(doc, [id]);
    expect(html).toContain("data-video=");
    const [spec] = htmlToSpecs(html);
    expect(spec?.video).toMatchObject({ src: SRC, speed: 1.5, fit: "contain" });
    expect(() => htmlToSpecs(`<div data-video='{"src":1}'></div>`)).toThrow(/src is a URL/);
  });

  it("emits a video element in copied JSX and Tailwind", () => {
    const { doc, id } = docWithVideo(fill({ speed: 1.5, start: 2 }));
    const jsx = toJsx(doc, [id]);
    expect(jsx).toContain("<video");
    expect(jsx).toContain(`src={"${SRC}"}`);
    expect(jsx).toContain(`poster={"${POSTER}"}`);
    expect(jsx).toMatch(/autoPlay\n\s+loop\n\s+muted\n\s+playsInline/);
    expect(jsx).toContain("video.playbackRate = 1.5; video.currentTime = 2;");
    const tailwind = toTailwindJsx(doc, [id]);
    expect(tailwind).toContain('className={"absolute inset-0 -z-10 size-full rounded-[inherit] object-cover"}');
  });

  it("leaves out flags that are off", () => {
    const code = videoJsx(normalizeVideoFill({ src: SRC, autoplay: false, loop: false, muted: false }));
    expect(code).not.toMatch(/autoPlay|loop|muted/);
    expect(code).toContain("playsInline");
  });

  it("survives a version snapshot", () => {
    const { doc, id } = docWithVideo();
    const restored = new CanvasDoc(docFromSnapshot(toSnapshot(doc)));
    expect(restored.node(id)?.video).toEqual(doc.node(id)?.video);
  });

  it("draws the main's video in its instances, and copies into component code", () => {
    const { doc, id, pageId } = docWithVideo();
    const main = createComponent(doc, [id]);
    const instance = createInstance(doc, main, { parentId: null, pageId });
    expect(doc.node(instance)?.video?.src).toBe(SRC);
    expect(componentCode(doc, [instance], "inline")).toContain("<video");
  });
});

describe("video fills in instances", () => {
  function setup() {
    const doc = new CanvasDoc();
    const pageId = doc.createPage("Page 1");
    const card = doc.createNode(
      {
        type: "frame",
        name: "Card",
        styles: { width: 300, height: 200 },
        children: [{ type: "rectangle", name: "Media", styles: { width: 300, height: 160 }, video: fill() }],
      },
      { parentId: null, pageId },
    );
    const main = createComponent(doc, [card]);
    const media = doc.childIds(main)[0] as string;
    const instance = createInstance(doc, main, { parentId: null, pageId });
    const layer = doc.childIds(instance)[0] as string;
    return { doc, main, media, instance, layer, pageId };
  }
  const other = normalizeVideoFill({
    src: "https://x.test/other.webm",
    speed: 2,
    start: 1,
    poster: "https://x.test/p.jpg",
  });

  it("override a layer's clip, poster, start and speed without touching the main", () => {
    const { doc, media, layer } = setup();
    expect(doc.node(layer)?.video?.src).toBe(SRC);
    doc.setVideo([layer], other);
    expect(doc.node(layer)?.video).toMatchObject({ src: other.src, speed: 2, start: 1, poster: other.poster });
    expect(doc.node(media)?.video?.src).toBe(SRC);
  });

  it("take a main's video off a layer, and reset back to it", () => {
    const { doc, layer, instance } = setup();
    doc.setVideo([layer], null);
    expect(doc.node(layer)?.video).toBeUndefined();
    resetOverrides(doc, instance);
    expect(doc.node(layer)?.video?.src).toBe(SRC);
  });

  it("override or remove the main's video on the instance's root", () => {
    const { doc, main, pageId } = setup();
    doc.setVideo([main], fill({ fit: "contain" }));
    const root = createInstance(doc, main, { parentId: null, pageId });
    expect(doc.node(root)?.video?.fit).toBe("contain");
    doc.setVideo([root], null);
    expect(doc.node(root)?.video).toBeUndefined();
    expect(doc.node(root)?.instance?.noVideo).toBe(true);
    // A snapshot keeps the removal, and a copy of the instance keeps it too.
    const restored = new CanvasDoc(docFromSnapshot(toSnapshot(doc)));
    expect(restored.node(root)?.video).toBeUndefined();
    const copy = doc.duplicateNodes([root]).ids[0] as string;
    expect(doc.node(copy)?.video).toBeUndefined();
    doc.setVideo([main], fill({ fit: "fill" }));
    expect(doc.node(copy)?.video).toBeUndefined();
  });

  it("copies an instance that shows its main's video as one that follows the main", () => {
    const { doc, main, pageId } = setup();
    doc.setVideo([main], fill());
    const root = createInstance(doc, main, { parentId: null, pageId });
    const copy = doc.duplicateNodes([root]).ids[0] as string;
    doc.setVideo([main], fill({ speed: 0.5 }));
    expect(doc.node(copy)?.video?.speed).toBe(0.5);
  });

  it("writes overridden videos as component props", () => {
    const { doc, layer, instance } = setup();
    doc.setVideo([layer], other);
    const code = componentCode(doc, [instance], "inline") ?? "";
    expect(code).toMatch(/mediaVideo = \(?\s*<video/);
    expect(code).toContain(`src={"${other.src}"}`);
    expect(code).toContain("{mediaVideo}");
  });
});

describe("playable copies for the render page", () => {
  const WEBM = "/api/assets/assets/file1/aaaaaaaaaaaaaaaaaaaaaaaa.webm";

  it("prefer the WebM copy, take a WebM clip as it is, and have none for a bare MP4", () => {
    expect(playableClip(fill({ webm: WEBM }))).toBe(WEBM);
    expect(playableClip(normalizeVideoFill({ src: WEBM }))).toBe(WEBM);
    expect(playableClip(fill())).toBeUndefined();
  });

  it("mark the poster with the clip and how it plays, for MCP video exports", () => {
    const { doc, id } = docWithVideo(fill({ webm: WEBM, speed: 2, start: 1 }));
    const html = renderDocumentHtml(doc, [id]);
    expect(html).toContain(`src="${POSTER}"`);
    const clip = /data-video-clip="([^"]+)"/.exec(html)?.[1]?.replace(/&quot;/g, '"');
    expect(JSON.parse(clip ?? "{}")).toEqual({ src: WEBM, start: 1, speed: 2, loop: true, duration: 8 });
    // A bare MP4 has nothing headless Chromium can play: its poster alone.
    const bare = docWithVideo(fill());
    expect(renderDocumentHtml(bare.doc, [bare.id])).not.toContain("data-video-clip");
  });
});
