import { readFileSync } from "node:fs";
import { transformWithOxc } from "vite";
import { describe, expect, it } from "vitest";
import { createBreakpoint } from "./breakpoints";
import { componentCode } from "./component-code";
import { createComponent, createInstance, resetOverrides } from "./component-ops";
import { CanvasDoc } from "./doc";
import {
  copyEmbed,
  describeEmbed,
  type Embed,
  embedAsset,
  embedPosterTime,
  isEmbedValue,
  MAX_SPLINE_BYTES,
  normalizeEmbed,
  normalizeSplineVariables,
  SPLINE_IMPORT,
  SPLINE_POSTER_MS,
  SPLINE_REACT_VERSION,
  SPLINE_RUNTIME_PATH,
  SPLINE_RUNTIME_VERSION,
  SPLINE_VIEWER_INTEGRITY,
  SPLINE_VIEWER_URL,
  type SplineEmbed,
  splineFileProblem,
  splineJsx,
  splineLink,
  splineLinkProblem,
} from "./embed";
import { effectiveStyles, toHtml, toJsx } from "./export";
import { htmlToSpecs } from "./html";
import { setInteractions } from "./prototype";
import { cleanAction, cleanTrigger, triggerKey } from "./prototype-model";
import { renderDocumentHtml, renderStyle } from "./render";
import { responsiveCode } from "./responsive-code";
import { docFromSnapshot, toSnapshot } from "./snapshot";
import { toTailwindJsx } from "./tailwind";

// Spline embeds (embed.ts): the model and its overrides, the links people paste, the scene check, copied code, and
// the prototype's reach into a scene.

const SCENE = "https://convex.test/assets/assets/file1/0123456789abcdef01234567.splinecode";
const OTHER = "https://convex.test/assets/assets/file1/89abcdef0123456789abcdef.splinecode";
const SOURCE = "https://prod.spline.design/6Wq1Q7YGyM-iab9i/scene.splinecode";
/** The first bytes every .splinecode surveyed starts with: a MessagePack record definition, then its field names. */
const HEAD = new Uint8Array([0xd4, 0x72, 0x40, 0x95, 0xa6, 0x73, 0x63, 0x68, 0x65, 0x6d, 0x61]);

const spline = (extra: Record<string, unknown> = {}) =>
  normalizeEmbed({ kind: "spline", scene: SCENE, sourceUrl: SOURCE, ...extra }) as SplineEmbed;
const splineAt = (doc: CanvasDoc, id: string) => doc.node(id)?.embed as SplineEmbed | undefined;

function docWithEmbed(embed: Embed = spline()) {
  const doc = new CanvasDoc();
  const pageId = doc.createPage("Page 1");
  const id = doc.createNode(
    { type: "frame", name: "Hero", styles: { width: 800, height: 600 }, embed },
    { parentId: null, pageId },
  );
  return { doc, id, pageId };
}

describe("the Spline embed model", () => {
  it("keeps the scene, where it came from, its variables, zoom and poster time", () => {
    expect(spline({ variables: { count: 3, on: true, title: "Hi" }, zoom: 1.25, posterTime: 400 })).toEqual({
      kind: "spline",
      scene: SCENE,
      sourceUrl: SOURCE,
      variables: { count: 3, on: true, title: "Hi" },
      zoom: 1.25,
      posterTime: 400,
    });
    // A zoom of 1 is the scene's own, and nulls are left out.
    expect(spline({ zoom: 1, variables: { gone: null } })).toEqual({ kind: "spline", scene: SCENE, sourceUrl: SOURCE });
    // An upload's full address goes back to its path, as a Rive one does.
    expect(
      (
        normalizeEmbed({
          kind: "spline",
          scene: "https://app.test/api/assets/assets/f/0123456789abcdef01234567.splinecode",
        }) as SplineEmbed
      ).scene,
    ).toBe("/api/assets/assets/f/0123456789abcdef01234567.splinecode");
  });

  it("refuses what Spline can't play, saying what to fix", () => {
    expect(() => normalizeEmbed({ kind: "spline" })).toThrow(/scene is the .splinecode's URL/);
    expect(() => normalizeEmbed({ kind: "spline", scene: "javascript:alert(1)" })).toThrow(/https URL/);
    expect(() => spline({ sourceUrl: "https://my.spline.design/robot-abc/" })).toThrow(/sourceUrl is a Spline code/);
    expect(() => spline({ zoom: 0 })).toThrow(/zoom is the camera zoom/);
    expect(() => spline({ zoom: 50 })).toThrow(/zoom is the camera zoom/);
    expect(() => spline({ posterTime: -5 })).toThrow(/posterTime is a time in ms/);
    expect(() => spline({ variables: { a: { b: 1 } } })).toThrow(/takes a number, true or false, or text/);
    expect(() => spline({ variables: { a: Number.NaN } })).toThrow(/finite number/);
    expect(() => spline({ variables: { a: "x".repeat(2001) } })).toThrow(/up to 2000 characters/);
    expect(() => spline({ artboard: "Main" })).toThrow(/A Spline embed has no "artboard"/);
    expect(() => normalizeSplineVariables([1])).toThrow(/variables is an object/);
  });

  it("knows its file, poster time and description, and copies never share variables", () => {
    const embed = spline({ variables: { count: 3, title: "Hi" }, zoom: 2 });
    expect(embedAsset(embed)).toBe(SCENE);
    expect(embedPosterTime(embed)).toBe(SPLINE_POSTER_MS);
    expect(embedPosterTime(spline({ posterTime: 2500 }))).toBe(2500);
    expect(describeEmbed(spline({ name: "Robot", variables: { a: 1 } }))).toBe("Robot, 1 variable");
    expect(describeEmbed(embed)).toBe("Spline scene, 2 variables, zoom 2");
    const copy = copyEmbed(embed);
    expect(copy).toEqual(embed);
    expect(copy.variables).not.toBe(embed.variables);
    expect(isEmbedValue(embed)).toBe(true);
    expect(isEmbedValue({ kind: "spline", asset: SCENE })).toBe(false);
    expect(isEmbedValue({ kind: "lottie", scene: SCENE })).toBe(false);
  });

  it("sits on a frame's layer like a Rive embed, survives copies and snapshots, and never goes on text", () => {
    const { doc, id, pageId } = docWithEmbed(spline({ variables: { count: 3 } }));
    expect(renderStyle(doc.requireNode(id)).isolation).toBe("isolate");
    expect(effectiveStyles(doc, doc.requireNode(id), { topLevel: "export" })).toMatchObject({ isolation: "isolate" });
    const copy = doc.duplicateNodes([id]).ids[0] as string;
    doc.setEmbed([id], spline({ variables: { count: 9 } }));
    expect(splineAt(doc, copy)?.variables).toEqual({ count: 3 });
    const restored = new CanvasDoc(docFromSnapshot(toSnapshot(doc)));
    expect(restored.node(id)?.embed).toEqual(doc.node(id)?.embed);
    const text = doc.createNode({ type: "text", text: "Hi" }, { parentId: null, pageId });
    doc.setEmbed([text], spline());
    expect(doc.node(text)?.embed).toBeUndefined();
  });

  it("puts a canvas with the scene and its poster time on the render page", () => {
    const { doc, id } = docWithEmbed(spline({ variables: { count: 3 }, zoom: 1.5 }));
    const html = renderDocumentHtml(doc, [id]);
    const layer = /<canvas data-embed-layer data-spline="([^"]*)" style="([^"]*)"><\/canvas>/.exec(html);
    expect(layer).not.toBeNull();
    const data = JSON.parse((layer?.[1] ?? "").replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
    expect(data).toMatchObject({ scene: SCENE, variables: { count: 3 }, zoom: 1.5, posterTime: SPLINE_POSTER_MS });
    expect(layer?.[2]).toContain("z-index: -1");
  });
});

describe("Spline embeds in instances and breakpoints", () => {
  function setup() {
    const doc = new CanvasDoc();
    const pageId = doc.createPage("Page 1");
    const card = doc.createNode(
      {
        type: "frame",
        name: "Card",
        styles: { width: 300, height: 300 },
        children: [{ type: "rectangle", name: "Scene", styles: { width: 300, height: 300 }, embed: spline() }],
      },
      { parentId: null, pageId },
    );
    const main = createComponent(doc, [card]);
    const art = doc.childIds(main)[0] as string;
    const instance = createInstance(doc, main, { parentId: null, pageId });
    const layer = doc.childIds(instance)[0] as string;
    return { doc, main, art, instance, layer, pageId };
  }

  it("override a layer's scene, variables and zoom without touching the main, and reset back", () => {
    const { doc, art, layer, instance } = setup();
    expect(splineAt(doc, layer)?.scene).toBe(SCENE);
    doc.setEmbed([layer], spline({ scene: OTHER, variables: { count: 5 }, zoom: 0.5 }));
    expect(doc.node(layer)?.embed).toMatchObject({ scene: OTHER, variables: { count: 5 }, zoom: 0.5 });
    expect(splineAt(doc, art)?.scene).toBe(SCENE);
    expect(splineAt(doc, art)?.variables).toBeUndefined();
    resetOverrides(doc, instance);
    expect(splineAt(doc, layer)?.scene).toBe(SCENE);
    doc.setEmbed([layer], null);
    expect(doc.node(layer)?.embed).toBeUndefined();
    expect(doc.node(art)?.embed).toBeDefined();
  });

  it("write an instance's own scene into component code as a prop", () => {
    const { doc, main, layer, pageId } = setup();
    doc.setEmbed([layer], spline({ scene: OTHER, sourceUrl: undefined }));
    const page = doc.createNode(
      { type: "frame", name: "Page", styles: { width: 400, height: 400 } },
      { parentId: null, pageId },
    );
    const placed = createInstance(doc, main, { parentId: page, pageId });
    doc.setEmbed([doc.childIds(placed)[0] as string], spline({ variables: { count: 2 } }));
    const code = componentCode(doc, [page], "inline");
    expect(code).toContain(
      `import Spline from "@splinetool/react-spline"; // @splinetool/react-spline@${SPLINE_REACT_VERSION}`,
    );
    expect(code).not.toContain("@rive-app/react-canvas");
    expect(code).toMatch(
      /sceneEmbed=\{<Spline\s+scene=\{"https:\/\/prod\.spline\.design\/6Wq1Q7YGyM-iab9i\/scene\.splinecode"\}/,
    );
    expect(code).toContain('spline.setVariables({"count":2});');
  });

  it("import Spline in component code when only an instance has a scene, not the main", () => {
    const doc = new CanvasDoc();
    const pageId = doc.createPage("Page 1");
    const card = doc.createNode(
      {
        type: "frame",
        name: "Card",
        styles: { width: 300, height: 300 },
        children: [{ type: "rectangle", name: "Scene", styles: { width: 300, height: 300 } }],
      },
      { parentId: null, pageId },
    );
    const main = createComponent(doc, [card]);
    const page = doc.createNode(
      { type: "frame", name: "Page", styles: { width: 400, height: 400 } },
      { parentId: null, pageId },
    );
    const placed = createInstance(doc, main, { parentId: page, pageId });
    doc.setEmbed([doc.childIds(placed)[0] as string], spline());
    const code = componentCode(doc, [page], "inline");
    expect(code).toContain("<Spline");
    expect(code).toContain(SPLINE_IMPORT);
  });

  it("follow the base design in a breakpoint, which can override them", () => {
    const doc = new CanvasDoc();
    const pageId = doc.createPage("Page 1");
    const home = doc.createNode(
      {
        type: "frame",
        name: "Home",
        styles: { width: 1440, height: 900 },
        children: [{ type: "frame", name: "Hero", styles: { width: 600, height: 600 }, embed: spline() }],
      },
      { parentId: null, pageId },
    );
    const hero = doc.childIds(home)[0] as string;
    const phone = createBreakpoint(doc, home, { width: 390 });
    const drawn = doc.childIds(phone)[0] as string;
    expect(splineAt(doc, drawn)?.scene).toBe(SCENE);
    doc.setEmbed([drawn], spline({ zoom: 0.6 }));
    expect(splineAt(doc, drawn)?.zoom).toBe(0.6);
    expect(splineAt(doc, hero)?.zoom).toBeUndefined();
  });
});

describe("Spline links", () => {
  it("know a code export, and say what to copy for every other kind of Spline link", () => {
    expect(splineLink(SOURCE)).toEqual({ kind: "code", url: SOURCE });
    expect(splineLink(`  ${SOURCE}?v=2  `)).toEqual({ kind: "code", url: SOURCE });
    expect(splineLink("https://my.spline.design/robotfollowcursorforlandingpage-abc123/")?.kind).toBe("viewer");
    expect(splineLink("https://app.spline.design/file/1b58b5de-6c0c-47f9-89ad-6702256b0a9c")?.kind).toBe("editor");
    expect(splineLink("https://app.spline.design/community/file/0d1e")?.kind).toBe("community");
    expect(splineLink("https://community.spline.design/file/abc")?.kind).toBe("community");
    expect(splineLink("https://my.spline.design/frame-123/scene.hanacode")?.kind).toBe("hana");
    for (const kind of ["viewer", "editor", "community"] as const)
      expect(splineLinkProblem({ kind, url: "" })).toMatch(
        /Export, then Code, and copy the URL that ends in scene\.splinecode/,
      );
    expect(splineLinkProblem({ kind: "viewer", url: "" })).toMatch(/viewer link \(my\.spline\.design\)/);
    expect(splineLinkProblem({ kind: "hana", url: "" })).toMatch(/Hana/);
    expect(splineLinkProblem({ kind: "code", url: SOURCE })).toBeNull();
  });

  it("leave everything else alone: other sites, look-alike hosts, other paths and plain text", () => {
    expect(splineLink("https://example.com/scene.splinecode")).toBeNull();
    expect(splineLink("https://spline.design.evil.test/x/scene.splinecode")).toBeNull();
    expect(splineLink("https://evilspline.design/x/scene.splinecode")).toBeNull();
    expect(splineLink("https://spline.design/pricing")).toBeNull();
    expect(splineLink(`look at ${SOURCE}`)).toBeNull();
    expect(splineLink("prod.spline.design/abc/scene.splinecode")).toBeNull();
    // A prod.spline.design URL that isn't a scene isn't a code export.
    expect(splineLink("https://prod.spline.design/abc/scene.spline")).toBeNull();
  });
});

describe("Spline scene checks", () => {
  it("take the scene format by its first bytes and refuse web pages and other files", () => {
    expect(splineFileProblem(HEAD)).toBeNull();
    expect(splineFileProblem(new Uint8Array([0x82, 0xa5]))).toBeNull();
    expect(splineFileProblem(new Uint8Array([]))).toMatch(/empty/);
    expect(splineFileProblem(new TextEncoder().encode("<!doctype html>"))).toMatch(/web page/);
    expect(splineFileProblem(new TextEncoder().encode('{"scene":1}'))).toMatch(/isn't a Spline scene/);
    expect(splineFileProblem(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toMatch(/isn't a Spline scene/);
    expect(MAX_SPLINE_BYTES).toBe(25 * 1024 * 1024);
  });

  it("pin the runtime the app serves, and the package matches", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../../../node_modules/@splinetool/runtime/package.json", import.meta.url), "utf8"),
    ) as { version: string };
    expect(manifest.version).toBe(SPLINE_RUNTIME_VERSION);
    const pinned = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(pinned.dependencies["@splinetool/runtime"]).toBe(SPLINE_RUNTIME_VERSION);
    expect(SPLINE_RUNTIME_PATH).toBe(`/vendor/spline/${SPLINE_RUNTIME_VERSION}`);
    expect(SPLINE_VIEWER_URL).toBe(
      `https://cdn.spline.design/@splinetool/viewer@${SPLINE_RUNTIME_VERSION}/build/spline-viewer.js`,
    );
    expect(SPLINE_VIEWER_INTEGRITY).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/);
  });
});

describe("Spline embeds in copied code", () => {
  it("draw as <Spline> with the code export, variables and zoom applied on load, in expression attributes", async () => {
    const embed = spline({ variables: { count: 3, title: 'a"b' }, zoom: 1.5 });
    const jsx = splineJsx(embed);
    expect(jsx).toContain(`scene={${JSON.stringify(SOURCE)}}`);
    expect(jsx).toContain("onLoad={(spline) => {");
    expect(jsx).toContain('spline.setVariables({"count":3,"title":"a\\"b"});');
    expect(jsx).toContain("spline.setZoom(1.5);");
    // It parses, and every prop survives as written.
    const { code } = await transformWithOxc(`out = ${jsx};`, "copy.jsx", { jsx: { runtime: "classic" } });
    const React = { createElement: (_type: unknown, given: Record<string, unknown>) => given };
    const props = new Function("React", "Spline", `let out; ${code} return out;`)(React, null) as Record<
      string,
      unknown
    >;
    expect(props.scene).toBe(SOURCE);
    const calls: unknown[][] = [];
    (props.onLoad as (app: unknown) => void)({
      setVariables: (...args: unknown[]) => calls.push(["setVariables", ...args]),
      setZoom: (...args: unknown[]) => calls.push(["setZoom", ...args]),
    });
    expect(calls).toEqual([
      ["setVariables", { count: 3, title: 'a"b' }],
      ["setZoom", 1.5],
    ]);
    // With nothing to apply there is no onLoad; without a code export, the kept copy loads.
    const plain = splineJsx(spline({ sourceUrl: undefined }), "", { src: "https://convex.test/x.splinecode" });
    expect(plain).not.toContain("onLoad");
    expect(plain).toContain('scene={"https://convex.test/x.splinecode"}');
  });

  it("import @splinetool/react-spline in JSX and Tailwind, and nothing of Rive's", () => {
    const { doc, id } = docWithEmbed(spline({ variables: { count: 3 } }));
    const jsx = toJsx(doc, [id]);
    expect(jsx).toContain('import Spline from "@splinetool/react-spline";');
    expect(jsx).toContain("<Spline");
    expect(jsx).not.toContain("RiveEmbed");
    const tailwind = toTailwindJsx(doc, [id]);
    expect(tailwind).toContain('import Spline from "@splinetool/react-spline";');
    expect(tailwind).toContain('className={"absolute inset-0 -z-10 size-full rounded-[inherit]"}');
  });

  it("draw as <spline-viewer> in HTML with the pinned script, and paste back through data-spline", () => {
    const { doc, id } = docWithEmbed(spline({ variables: { count: 3 }, zoom: 2 }));
    const html = toHtml(doc, [id]);
    expect(html).toContain(`<spline-viewer data-spline-viewer url="${SOURCE}"`);
    expect(html).toContain(
      `<script type="module" src="${SPLINE_VIEWER_URL}" integrity="${SPLINE_VIEWER_INTEGRITY}" crossorigin="anonymous"></script>`,
    );
    expect(html.match(/<script /g)).toHaveLength(1);
    expect(html).not.toContain("rive");
    const [spec] = htmlToSpecs(html);
    expect(spec?.embed).toEqual(spline({ variables: { count: 3 }, zoom: 2 }));
    expect(spec?.children ?? []).toHaveLength(0);
  });

  it("take data-spline as JSON or a bare scene URL, and refuse links that aren't the scene", () => {
    const [bare] = htmlToSpecs(`<div style="width: 100px; height: 100px" data-spline="${SOURCE}"></div>`);
    expect(bare?.embed).toEqual({ kind: "spline", scene: SOURCE, sourceUrl: SOURCE });
    const [json] = htmlToSpecs(`<div data-spline='{"scene":"${SCENE}","variables":{"title":"Hello"}}'></div>`);
    expect(json?.embed).toEqual({ kind: "spline", scene: SCENE, variables: { title: "Hello" } });
    expect(() => htmlToSpecs(`<div data-spline="https://my.spline.design/robot-abc/"></div>`)).toThrow(/viewer link/);
    expect(() => htmlToSpecs(`<div data-spline='{"scene":1'></div>`)).toThrow(/data-spline must be JSON/);
    expect(() => htmlToSpecs(`<div data-spline='{"scene":"${SCENE}","fit":"cover"}'></div>`)).toThrow(/no "fit"/);
  });

  it("carry both runtimes when a design has a Rive and a Spline embed", () => {
    const doc = new CanvasDoc();
    const pageId = doc.createPage("Page 1");
    const id = doc.createNode(
      {
        type: "frame",
        name: "Both",
        styles: { width: 800, height: 600 },
        children: [
          { type: "frame", name: "S", styles: { width: 100, height: 100 }, embed: spline() },
          {
            type: "frame",
            name: "R",
            styles: { width: 100, height: 100 },
            embed: normalizeEmbed({
              kind: "rive",
              asset: "https://convex.test/assets/assets/f/0123456789abcdef01234567.riv",
            }),
          },
        ],
      },
      { parentId: null, pageId },
    );
    const jsx = toJsx(doc, [id]);
    expect(jsx).toContain('import Spline from "@splinetool/react-spline";');
    expect(jsx).toContain("@rive-app/react-canvas");
    expect(jsx).toContain("function RiveEmbed(");
    const html = toHtml(doc, [id]);
    expect(html).toContain("<spline-viewer");
    expect(html).toContain("<canvas data-rive-canvas");
    expect(html).toContain("@rive-app/canvas@");
    expect(html).toContain("@splinetool/viewer@");
  });

  it("draw in responsive code with its settings on the viewer", () => {
    const doc = new CanvasDoc();
    const pageId = doc.createPage("Page 1");
    const home = doc.createNode(
      {
        type: "frame",
        name: "Home",
        styles: { width: 1440, height: 900 },
        children: [{ type: "frame", name: "Hero", styles: { width: 600, height: 600 }, embed: spline() }],
      },
      { parentId: null, pageId },
    );
    createBreakpoint(doc, home, { width: 390 });
    const html = responsiveCode(doc, [home], "html") ?? "";
    expect(html).toContain('<spline-viewer data-spline="');
    expect(html).toContain(SPLINE_VIEWER_URL);
    const react = responsiveCode(doc, [home], "react") ?? "";
    expect(react).toContain('import Spline from "@splinetool/react-spline";');
  });
});

describe("Spline scenes in prototypes", () => {
  function site() {
    const doc = new CanvasDoc();
    const pageId = doc.createPage("Page 1");
    const home = doc.createNode(
      {
        type: "frame",
        name: "Home",
        styles: { width: 800, height: 600 },
        children: [
          { type: "frame", name: "Scene", styles: { width: 400, height: 300 }, embed: spline() },
          { type: "frame", name: "Button", styles: { width: 100, height: 40 } },
        ],
      },
      { parentId: null, pageId },
    );
    const [scene, button] = doc.childIds(home) as [string, string];
    return { doc, home, scene, button };
  }

  it("set a variable to a number, boolean or text, or emit an event on an object", () => {
    const { doc, scene, button } = site();
    const actions = [
      { type: "setEmbedInput", targetId: scene, input: "cubeScale", value: 3 },
      { type: "setEmbedInput", targetId: scene, input: "title", value: "Hello" },
      { type: "setEmbedInput", targetId: scene, input: "on", value: false },
      { type: "setEmbedInput", targetId: scene, input: "mouseDown:Cube" },
    ];
    const [interaction] = setInteractions(doc, button, [{ trigger: { type: "click" }, actions }]);
    expect(interaction?.actions).toEqual(actions);
    expect(cleanAction({ type: "setEmbedInput", targetId: scene, input: "count", value: "4" })).toMatchObject({
      value: 4,
    });
    // An event needs its object: a bare name is a variable, which needs a value.
    expect(() =>
      setInteractions(doc, button, [
        { trigger: { type: "click" }, actions: [{ type: "setEmbedInput", targetId: scene, input: "mouseDown" }] },
      ]),
    ).toThrow(/emitted on an object, like "mouseDown:Cube"/);
  });

  it("refuse text for a Rive target, whose inputs are numbers and booleans", () => {
    const { doc, button, home } = site();
    const rive = doc.createNode(
      {
        type: "frame",
        name: "Player",
        styles: { width: 100, height: 100 },
        embed: normalizeEmbed({
          kind: "rive",
          asset: "https://convex.test/assets/assets/f/0123456789abcdef01234567.riv",
        }),
      },
      { parentId: home },
    );
    expect(() =>
      setInteractions(doc, button, [
        {
          trigger: { type: "click" },
          actions: [{ type: "setEmbedInput", targetId: rive, input: "level", value: "high" }],
        },
      ]),
    ).toThrow(/plays a Rive file, whose inputs take a number or true or false/);
  });

  it("listen for the scene's events by name, on any object or one", () => {
    const { doc, scene } = site();
    expect(cleanTrigger({ type: "embedEvent", name: "mouseDown:Cube" })).toEqual({
      type: "embedEvent",
      name: "mouseDown:Cube",
    });
    expect(triggerKey({ type: "embedEvent", name: "mouseDown" })).not.toBe(
      triggerKey({ type: "embedEvent", name: "mouseDown:Cube" }),
    );
    const set = setInteractions(doc, scene, [
      {
        trigger: { type: "embedEvent", name: "mouseDown:Cube" },
        actions: [{ type: "setEmbedInput", targetId: scene, input: "count", value: 1 }],
      },
    ]);
    expect(set[0]?.trigger).toEqual({ type: "embedEvent", name: "mouseDown:Cube" });
  });
});
