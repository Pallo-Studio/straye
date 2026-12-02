import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { transformWithOxc } from "vite";
import { describe, expect, it } from "vitest";
import { createBreakpoint } from "./breakpoints";
import { componentCode } from "./component-code";
import { createComponent, createInstance, resetOverrides } from "./component-ops";
import { CanvasDoc } from "./doc";
import {
  describeEmbed,
  type Embed,
  embedPosterTime,
  normalizeEmbed,
  RIVE_POSTER_MS,
  RIVE_RUNTIME_VERSION,
  RIVE_SCRIPT_INTEGRITY,
  type RiveEmbed,
  riveFileProblem,
  riveJsx,
} from "./embed";

/** A Rive embed from what a test gives (normalizeEmbed answers any kind). */
const riveOf = (input: unknown) => normalizeEmbed(input) as RiveEmbed;
/** A layer's embed, read as a Rive one. */
const riveAt = (doc: CanvasDoc, id: string) => doc.node(id)?.embed as RiveEmbed | undefined;

import { effectiveStyles, toHtml, toJsx } from "./export";
import { htmlToSpecs } from "./html";
import { renderDocumentHtml, renderStyle } from "./render";
import { responsiveCode } from "./responsive-code";
import { docFromSnapshot, toSnapshot } from "./snapshot";
import { toTailwindJsx } from "./tailwind";
import { normalizeVideoFill, videoJsx } from "./video";

const ASSET = "https://convex.test/assets/assets/file1/0123456789abcdef01234567.riv";
const OTHER = "https://convex.test/assets/assets/file1/89abcdef0123456789abcdef.riv";
const FIXTURE = new URL("../../../src/editor/embeds/fixtures/digital_music_player.riv", import.meta.url);

function rive(extra: Record<string, unknown> = {}): RiveEmbed {
  return riveOf({ kind: "rive", asset: ASSET, name: "player.riv", stateMachine: "State Machine 1", ...extra });
}

function docWithEmbed(embed: Embed = rive()) {
  const doc = new CanvasDoc();
  const pageId = doc.createPage("Page 1");
  const id = doc.createNode(
    { type: "frame", name: "Player", styles: { width: 500, height: 500 }, embed },
    { parentId: null, pageId },
  );
  return { doc, id, pageId };
}

describe("the embed model", () => {
  it("fills in defaults and keeps what it is given", () => {
    expect(riveOf({ asset: ASSET })).toEqual({
      kind: "rive",
      asset: ASSET,
      fit: "contain",
      alignment: "center",
    });
    expect(
      riveOf({
        kind: "rive",
        asset: ASSET,
        artboard: "V2",
        stateMachine: "State Machine 1",
        fit: "cover",
        alignment: "topLeft",
        inputs: { volume: "60", isPlaying: "true", gone: null },
        posterTime: "1500.4",
        width: 500,
        height: 500,
      }),
    ).toEqual({
      kind: "rive",
      asset: ASSET,
      artboard: "V2",
      stateMachine: "State Machine 1",
      fit: "cover",
      alignment: "topLeft",
      inputs: { volume: 60, isPlaying: true },
      posterTime: 1500,
      width: 500,
      height: 500,
    });
  });

  it("says what to fix", () => {
    expect(() => riveOf({ asset: ASSET, kind: "lottie" })).toThrow(/kind is one of rive/);
    expect(() => riveOf({ asset: "http://example.com/a.riv" })).toThrow(/https URL/);
    expect(() => riveOf({ asset: ASSET, fit: "stretch" })).toThrow(/fit is one of contain, cover/);
    expect(() => riveOf({ asset: ASSET, alignment: "middle" })).toThrow(/alignment is one of/);
    expect(() => riveOf({ asset: ASSET, inputs: { level: "high" } })).toThrow(/takes a number or true/);
    expect(() => riveOf({ asset: ASSET, posterTime: -1 })).toThrow(/posterTime is a time in ms/);
    expect(() => riveOf({ asset: ASSET, loop: true })).toThrow(/no "loop"/);
    expect(() => riveOf({ asset: ASSET, stateMachine: "a", animation: "b" })).toThrow(/not both/);
  });

  it("takes an uploaded .riv's address, plain http on a local deployment, and https links", () => {
    expect(riveOf({ asset: "http://127.0.0.1:3211/assets/assets/f/0123456789abcdef01234567.riv" }).asset).toBe(
      "http://127.0.0.1:3211/assets/assets/f/0123456789abcdef01234567.riv",
    );
    expect(riveOf({ asset: "https://cdn.example.com/x.riv" }).asset).toBe("https://cdn.example.com/x.riv");
    expect(() => riveOf({ asset: "javascript:alert(1)" })).toThrow(/https URL/);
  });

  it("shows stills a second in unless it names its own poster time", () => {
    expect(embedPosterTime(rive())).toBe(RIVE_POSTER_MS);
    expect(embedPosterTime(rive({ posterTime: 250 }))).toBe(250);
    expect(describeEmbed(rive({ inputs: { volume: 1, isPlaying: true } }))).toBe(
      "player.riv, State Machine 1, 2 inputs",
    );
  });
});

describe("Rive file checks", () => {
  it("know a real .riv by its fingerprint and format version", () => {
    const bytes = new Uint8Array(readFileSync(FIXTURE));
    expect(riveFileProblem(bytes.subarray(0, 16))).toBeNull();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(riveFileProblem(png)).toMatch(/isn't a Rive file/);
    expect(riveFileProblem(new Uint8Array([0x52, 0x49, 0x56]))).toMatch(/isn't a Rive file/);
    const future = bytes.slice(0, 16);
    future[4] = 8;
    expect(riveFileProblem(future)).toMatch(/format version 8; Straye plays version 7/);
  });

  it("pin the runtime the app serves and copied HTML loads", () => {
    const root = new URL("../../../node_modules/@rive-app/canvas/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as { version: string };
    expect(manifest.version).toBe(RIVE_RUNTIME_VERSION);
    const pinned = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(pinned.dependencies["@rive-app/canvas"]).toBe(RIVE_RUNTIME_VERSION);
    const digest = createHash("sha384")
      .update(readFileSync(new URL("rive.js", root)))
      .digest("base64");
    expect(RIVE_SCRIPT_INTEGRITY).toBe(`sha384-${digest}`);
  });
});

describe("embeds in the doc", () => {
  it("stores, reads, copies and removes an embed", () => {
    const { doc, id } = docWithEmbed(rive({ inputs: { volume: 40 } }));
    expect(doc.node(id)?.embed).toMatchObject({ kind: "rive", asset: ASSET, inputs: { volume: 40 } });
    const copy = doc.duplicateNodes([id]).ids[0] as string;
    expect(riveAt(doc, copy)?.asset).toBe(ASSET);
    // A copy never shares the inputs object with the original.
    doc.setEmbed([id], rive({ inputs: { volume: 90 } }));
    expect(riveAt(doc, copy)?.inputs).toEqual({ volume: 40 });
    doc.setEmbed([id], null);
    expect(doc.node(id)?.embed).toBeUndefined();
  });

  it("never puts one on text", () => {
    const { doc, pageId } = docWithEmbed();
    const text = doc.createNode({ type: "text", text: "Hi" }, { parentId: null, pageId });
    doc.setEmbed([text], rive());
    expect(doc.node(text)?.embed).toBeUndefined();
  });

  it("isolates the node so the layer sits above its background and under its children", () => {
    const { doc, id } = docWithEmbed();
    const node = doc.requireNode(id);
    expect(renderStyle(node).isolation).toBe("isolate");
    expect(effectiveStyles(doc, node, { topLevel: "export" })).toMatchObject({
      position: "relative",
      isolation: "isolate",
    });
  });

  it("puts a canvas with the embed and its poster time on the render page", () => {
    const { doc, id } = docWithEmbed();
    const html = renderDocumentHtml(doc, [id]);
    const layer = /<canvas data-embed-layer data-rive="([^"]*)" style="([^"]*)"><\/canvas>/.exec(html);
    expect(layer).not.toBeNull();
    const data = JSON.parse((layer?.[1] ?? "").replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
    expect(data).toMatchObject({ asset: ASSET, stateMachine: "State Machine 1", posterTime: RIVE_POSTER_MS });
    expect(layer?.[2]).toContain("z-index: -1");
  });

  it("survives a version snapshot", () => {
    const { doc, id } = docWithEmbed(rive({ inputs: { isPlaying: true } }));
    const restored = new CanvasDoc(docFromSnapshot(toSnapshot(doc)));
    expect(restored.node(id)?.embed).toEqual(doc.node(id)?.embed);
  });
});

describe("embeds in instances and breakpoints", () => {
  function setup() {
    const doc = new CanvasDoc();
    const pageId = doc.createPage("Page 1");
    const card = doc.createNode(
      {
        type: "frame",
        name: "Card",
        styles: { width: 300, height: 300 },
        children: [{ type: "rectangle", name: "Art", styles: { width: 300, height: 300 }, embed: rive() }],
      },
      { parentId: null, pageId },
    );
    const main = createComponent(doc, [card]);
    const art = doc.childIds(main)[0] as string;
    const instance = createInstance(doc, main, { parentId: null, pageId });
    const layer = doc.childIds(instance)[0] as string;
    return { doc, main, art, instance, layer, pageId };
  }

  it("override a layer's file, state machine and inputs without touching the main", () => {
    const { doc, art, layer } = setup();
    expect(riveAt(doc, layer)?.asset).toBe(ASSET);
    doc.setEmbed([layer], rive({ asset: OTHER, inputs: { volume: 5 } }));
    expect(doc.node(layer)?.embed).toMatchObject({ asset: OTHER, inputs: { volume: 5 } });
    expect(riveAt(doc, art)?.asset).toBe(ASSET);
  });

  it("take a main's embed off a layer, and reset back to it", () => {
    const { doc, layer, instance } = setup();
    doc.setEmbed([layer], null);
    expect(doc.node(layer)?.embed).toBeUndefined();
    resetOverrides(doc, instance);
    expect(riveAt(doc, layer)?.asset).toBe(ASSET);
  });

  it("override or remove the main's embed on the instance's root, kept through copies and snapshots", () => {
    const { doc, main, pageId } = setup();
    doc.setEmbed([main], rive({ fit: "cover" }));
    const root = createInstance(doc, main, { parentId: null, pageId });
    expect(riveAt(doc, root)?.fit).toBe("cover");
    doc.setEmbed([root], null);
    expect(doc.node(root)?.embed).toBeUndefined();
    expect(doc.node(root)?.instance?.noEmbed).toBe(true);
    const restored = new CanvasDoc(docFromSnapshot(toSnapshot(doc)));
    expect(restored.node(root)?.embed).toBeUndefined();
    const copy = doc.duplicateNodes([root]).ids[0] as string;
    expect(doc.node(copy)?.embed).toBeUndefined();
    doc.setEmbed([main], rive({ fit: "fill" }));
    expect(doc.node(copy)?.embed).toBeUndefined();
    // An instance that shows its main's embed follows the main.
    const following = createInstance(doc, main, { parentId: null, pageId });
    const twin = doc.duplicateNodes([following]).ids[0] as string;
    doc.setEmbed([main], rive({ alignment: "bottomRight" }));
    expect(riveAt(doc, twin)?.alignment).toBe("bottomRight");
  });

  it("write an instance's own embed into component code, as a prop that defaults to the main's", () => {
    const { doc, main, layer, instance, pageId } = setup();
    doc.setEmbed([layer], rive({ asset: OTHER }));
    // And one on a root, over its main's, and one taken off a root.
    doc.setEmbed([main], rive({ fit: "cover" }));
    const root = createInstance(doc, main, { parentId: null, pageId });
    doc.setEmbed([root], rive({ asset: OTHER, artboard: "Mine" }));
    const bare = createInstance(doc, main, { parentId: null, pageId });
    doc.setEmbed([bare], null);
    const code = componentCode(doc, [instance, root, bare], "inline") ?? "";
    // The main draws its embed through the props, its own file by default.
    expect(code).toMatch(/artEmbed = \(?\s*<RiveEmbed\s+src=\{"[^"]*0123456789abcdef01234567\.riv"\}/);
    expect(code).toContain("{artEmbed}");
    expect(code).toMatch(/cardEmbed = \(?\s*<RiveEmbed/);
    // Each usage hands over what it draws.
    expect(code).toMatch(/artEmbed=\{<RiveEmbed\s+src=\{"[^"]*89abcdef0123456789abcdef\.riv"\}/);
    expect(code).toMatch(/cardEmbed=\{<RiveEmbed\s+src=\{"[^"]*89abcdef0123456789abcdef\.riv"\}\s+artboard=\{"Mine"\}/);
    expect(code).toContain("cardEmbed={null}");
  });

  it("carry a detached instance's embed into the plain frame it becomes", () => {
    const { doc, layer, instance } = setup();
    doc.setEmbed([layer], rive({ asset: OTHER }));
    doc.detach(instance);
    const child = doc.childIds(instance)[0] as string;
    expect(riveAt(doc, child)?.asset).toBe(OTHER);
    expect(doc.node(child)?.source).toBeUndefined();
  });

  it("follow the base design in a breakpoint, which can override them", () => {
    const doc = new CanvasDoc();
    const pageId = doc.createPage("Page 1");
    const home = doc.createNode(
      {
        type: "frame",
        name: "Home",
        styles: { width: 1440, height: 900 },
        children: [{ type: "frame", name: "Hero", styles: { width: 600, height: 600 }, embed: rive() }],
      },
      { parentId: null, pageId },
    );
    const hero = doc.childIds(home)[0] as string;
    const phone = createBreakpoint(doc, home, { width: 390 });
    const drawn = doc.childIds(phone)[0] as string;
    expect(riveAt(doc, drawn)?.asset).toBe(ASSET);
    doc.setEmbed([drawn], rive({ fit: "cover", inputs: { volume: 10 } }));
    expect(doc.node(drawn)?.embed).toMatchObject({ fit: "cover", inputs: { volume: 10 } });
    expect(riveAt(doc, hero)?.fit).toBe("contain");
    doc.setEmbed([drawn], null);
    expect(doc.node(drawn)?.embed).toBeUndefined();
    expect(doc.node(hero)?.embed).toBeDefined();
  });
});

describe("embeds in code", () => {
  it("write names with quotes and backslashes as JSX that parses back to the same strings", async () => {
    // JSX string attributes have no escapes, so every string goes in an expression attribute.
    const odd = ['a"b', "a\\b"];
    const props = async (jsx: string) => {
      const { code } = await transformWithOxc(`out = ${jsx.trim()};`, "copy.jsx", { jsx: { runtime: "classic" } });
      const React = { createElement: (_type: unknown, given: Record<string, unknown>) => given };
      return new Function("React", "RiveEmbed", "Fit", "Alignment", `let out; ${code} return out;`)(
        React,
        null,
        {},
        {},
      );
    };
    for (const name of odd) {
      const embed = { ...rive({ artboard: name, stateMachine: name }), animation: name };
      expect(await props(riveJsx(embed, "", { src: `https://x.test/${name}.riv`, className: name }))).toMatchObject({
        src: `https://x.test/${name}.riv`,
        artboard: name,
        stateMachine: name,
        animation: name,
        className: name,
      });
      const fill = normalizeVideoFill({ src: "https://x.test/clip.mp4" });
      const media = { src: `https://x.test/${name}.mp4`, poster: `https://x.test/${name}.jpg`, className: name };
      expect(await props(videoJsx(fill, "", media))).toMatchObject(media);
    }
  });

  it("round-trip through HTML with data-rive, the canvas it draws on skipped", () => {
    const { doc, id } = docWithEmbed(rive({ inputs: { volume: 60 }, fit: "cover" }));
    const html = toHtml(doc, [id]);
    expect(html).toContain("data-rive=");
    expect(html).toContain("<canvas data-rive-canvas");
    const [spec] = htmlToSpecs(html);
    expect(spec?.embed).toMatchObject({ asset: ASSET, fit: "cover", inputs: { volume: 60 } });
    expect(spec?.children ?? []).toHaveLength(0);
    expect(() => htmlToSpecs(`<div data-rive='{"asset":1}'></div>`)).toThrow(/asset is the .riv file's URL/);
    expect(() => htmlToSpecs(`<div data-rive='not json'></div>`)).toThrow(/data-rive must be JSON/);
  });

  it("ends copied HTML with the pinned runtime, its integrity hash and the script that plays each box", () => {
    const { doc, id } = docWithEmbed(rive({ inputs: { isPlaying: true } }));
    const html = toHtml(doc, [id]);
    expect(html).toContain(
      `<script src="https://cdn.jsdelivr.net/npm/@rive-app/canvas@${RIVE_RUNTIME_VERSION}/rive.js" integrity="${RIVE_SCRIPT_INTEGRITY}" crossorigin="anonymous"></script>`,
    );
    expect(html).toContain("new rive.Rive({");
    expect(html).toContain("stateMachines: embed.stateMachine");
    expect(html.match(/<script src=/g)).toHaveLength(1);
    // Nothing to play, no runtime.
    const plain = new CanvasDoc();
    const page = plain.createPage("Page 1");
    const box = plain.createNode(
      { type: "frame", name: "Box", styles: { width: 10, height: 10 } },
      { parentId: null, pageId: page },
    );
    expect(toHtml(plain, [box])).not.toContain("<script");
  });

  it("draws with useRive in copied JSX: the file, artboard, state machine, layout and starting inputs", () => {
    const { doc, id } = docWithEmbed(rive({ artboard: "V2", inputs: { volume: 60, isPlaying: true } }));
    const jsx = toJsx(doc, [id]);
    expect(jsx.startsWith('import { Alignment, Fit, Layout, useRive } from "@rive-app/react-canvas";')).toBe(true);
    expect(jsx).toContain("function RiveEmbed(");
    expect(jsx).toContain("useRive({");
    expect(jsx).toContain("onRiveReady");
    expect(jsx).toContain(`src={"${ASSET}"}`);
    expect(jsx).toContain('artboard={"V2"}');
    expect(jsx).toContain('stateMachine={"State Machine 1"}');
    expect(jsx).toContain("fit={Fit.Contain}");
    expect(jsx).toContain("alignment={Alignment.Center}");
    expect(jsx).toContain('inputs={{"volume":60,"isPlaying":true}}');
    // Once, however many embeds.
    expect(jsx.match(/function RiveEmbed/g)).toHaveLength(1);
    const tailwind = toTailwindJsx(doc, [id]);
    expect(tailwind).toContain('className={"absolute inset-0 -z-10 size-full rounded-[inherit]"}');
    expect(tailwind).toContain("function RiveEmbed(");
  });

  it("keeps the embed in Motion output too, where the layer itself becomes a motion element", () => {
    const { doc, id } = docWithEmbed();
    doc.setAnimation(
      [id],
      [
        {
          name: "fade",
          duration: 400,
          delay: 0,
          easing: "easeOut",
          iterations: 1,
          direction: "normal",
          fillMode: "both",
          trigger: "load",
        },
      ],
    );
    const jsx = toJsx(doc, [id], { animation: "motion" });
    expect(jsx).toContain("<motion.div");
    expect(jsx).toContain("<RiveEmbed");
    expect(jsx).toContain("@rive-app/react-canvas");
  });

  it("copies with components and responsive designs", () => {
    const { doc, id, pageId } = docWithEmbed();
    const main = createComponent(doc, [id]);
    const instance = createInstance(doc, main, { parentId: null, pageId });
    const code = componentCode(doc, [instance], "inline") ?? "";
    expect(code).toContain("<RiveEmbed");
    expect(code).toContain("function RiveEmbed(");
    expect(code).toContain("@rive-app/react-canvas");

    const site = new CanvasDoc();
    const page = site.createPage("Page 1");
    const home = site.createNode(
      {
        type: "frame",
        name: "Home",
        styles: { width: 1440, height: 900 },
        children: [{ type: "frame", name: "Hero", styles: { width: 400, height: 400 }, embed: rive() }],
      },
      { parentId: null, pageId: page },
    );
    createBreakpoint(site, home, { width: 390 });
    const react = responsiveCode(site, [home], "react") ?? "";
    expect(react).toContain("<RiveEmbed");
    expect(react).toContain("function RiveEmbed(");
    const html = responsiveCode(site, [home], "html") ?? "";
    expect(html).toContain("<canvas data-rive=");
    expect(html).toContain(RIVE_SCRIPT_INTEGRITY);
  });
});
