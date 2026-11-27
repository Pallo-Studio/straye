import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { componentCode } from "./component-code";
import {
  applyLibrary,
  buildLibrary,
  combineAsVariants,
  createComponent,
  createInstance,
  swapInstance,
} from "./component-ops";
import { CanvasDoc, Refusal } from "./doc";
import { toJsx } from "./export";
import {
  listFlows,
  ownInteractions,
  pageInteractions,
  setFlowStart,
  setInteractions,
  setPresentation,
  setScrollBehavior,
  startingFrame,
} from "./prototype";
import { pagePath } from "./prototype-code";
import { cleanInteractions, cleanTransition, type Interaction, inheritInteractions } from "./prototype-model";
import { setSemantics } from "./semantics-ops";
import { toHtmlDocument, withFrameMetadata } from "./seo-code";
import { docFromSnapshot, restoreSnapshot, toSnapshot } from "./snapshot";
import { toTailwindJsx } from "./tailwind";

function fresh(ydoc = new Y.Doc(), origin: unknown = "test") {
  const doc = new CanvasDoc(ydoc, { origin });
  const pageId = doc.ensurePage();
  return { doc, pageId };
}

/** A small site: Home (with a nav link and a hero), About, and a Menu frame for overlays. */
function site(doc: CanvasDoc, pageId: string) {
  const home = doc.createArtboard(pageId, { name: "Home", styles: { width: 1440, height: 2000 } });
  const about = doc.createArtboard(pageId, { name: "About" });
  const menu = doc.createArtboard(pageId, { name: "Menu", styles: { width: 300, height: 600 } });
  const [nav, hero] = doc.insertSpecs(
    [
      { type: "frame", name: "Nav", children: [{ type: "text", name: "About link", text: "About" }] },
      { type: "frame", name: "Hero", styles: { height: 900 } },
    ],
    { parentId: home },
  ) as [string, string];
  const [link] = doc.childIds(nav) as [string];
  return { home, about, menu, nav, hero, link };
}

const click = (destinationId: string, extra: Record<string, unknown> = {}) => [
  { trigger: { type: "click" }, actions: [{ type: "navigate", destinationId, ...extra }] },
];

describe("checking interactions", () => {
  it("fills in ids, default transitions and overlay settings", () => {
    const [one, two] = cleanInteractions([
      { trigger: { type: "click" }, actions: [{ type: "navigate", destinationId: "a" }] },
      { trigger: { type: "afterDelay", delay: "1200" }, action: { type: "openOverlay", destinationId: "b" } },
    ]) as [Interaction, Interaction];
    expect(one.id).toMatch(/^\w+$/);
    expect(one.actions[0]).toEqual({
      type: "navigate",
      destinationId: "a",
      transition: { type: "instant", duration: 300, easing: "easeOut" },
    });
    expect(two.trigger).toEqual({ type: "afterDelay", delay: 1200 });
    expect(two.actions[0]).toMatchObject({ overlay: { position: "center", closeOnOutside: true } });
  });

  it("gives directional transitions a direction and clamps durations", () => {
    expect(cleanTransition({ type: "push", duration: 99999 })).toEqual({
      type: "push",
      direction: "left",
      duration: 10000,
      easing: "easeOut",
    });
    expect(cleanTransition({ type: "dissolve", direction: "left", duration: 200, easing: "linear" })).toEqual({
      type: "dissolve",
      duration: 200,
      easing: "linear",
    });
  });

  it("says what is wrong with a bad value", () => {
    expect(() => cleanInteractions([{ trigger: { type: "drag" }, actions: [{ type: "back" }] }])).toThrow(
      /trigger type must be one of click, hover, press, afterDelay, key/,
    );
    expect(() => cleanInteractions([{ trigger: { type: "click" }, actions: [] }])).toThrow(/at least one action/);
    expect(() =>
      cleanInteractions([{ trigger: { type: "click" }, actions: [{ type: "openUrl", url: "javascript:alert(1)" }] }]),
    ).toThrow(/https/);
    expect(() => cleanInteractions([{ trigger: { type: "key" }, actions: [{ type: "back" }] }])).toThrow(/needs a key/);
  });
});

describe("interactions on the doc", () => {
  it("stores, reads and clears a node's interactions", () => {
    const { doc, pageId } = fresh();
    const { link, about } = site(doc, pageId);
    const [saved] = setInteractions(doc, link, click(about, { transition: { type: "smartAnimate", duration: 400 } }));
    expect(doc.node(link)?.interactions).toEqual([saved]);
    expect(saved?.actions[0]).toMatchObject({ transition: { type: "smartAnimate", duration: 400, easing: "easeOut" } });
    expect(pageInteractions(doc, pageId)).toEqual([{ nodeId: link, interaction: saved }]);
    setInteractions(doc, link, []);
    expect(doc.node(link)?.interactions).toBeUndefined();
  });

  it("refuses destinations that don't fit", () => {
    const { doc, pageId } = fresh();
    const { link, hero, about, home } = site(doc, pageId);
    expect(() => setInteractions(doc, link, click("nope"))).toThrow(/No node nope/);
    expect(() => setInteractions(doc, link, click(hero))).toThrow(/top-level frame/);
    const other = doc.createPage("Other");
    const far = doc.createArtboard(other, { name: "Far" });
    expect(() => setInteractions(doc, link, click(far))).toThrow(Refusal);
    expect(() =>
      setInteractions(doc, link, [
        { trigger: { type: "click" }, actions: [{ type: "scrollTo", destinationId: about }] },
      ]),
    ).toThrow(/same top-level frame/);
    // Scrolling to a layer in its own frame is fine, and so is a node going back to its own frame.
    setInteractions(doc, link, [{ trigger: { type: "click" }, actions: [{ type: "scrollTo", destinationId: hero }] }]);
    setInteractions(doc, link, click(home));
    expect(doc.node(link)?.interactions?.[0]?.actions[0]).toMatchObject({ destinationId: home });
  });

  it("undoes and redoes as one step", () => {
    const ydoc = new Y.Doc();
    const { doc, pageId } = fresh(ydoc, "me");
    const { link, about } = site(doc, pageId);
    const undo = new Y.UndoManager([doc.nodesMap], { trackedOrigins: new Set(["me"]) });
    undo.stopCapturing();
    setInteractions(doc, link, click(about));
    setScrollBehavior(doc, [link], { position: "fixed" });
    expect(doc.node(link)?.scroll).toEqual({ position: "fixed" });
    undo.undo();
    expect(doc.node(link)?.interactions).toBeUndefined();
    expect(doc.node(link)?.scroll).toBeUndefined();
    undo.redo();
    expect(doc.node(link)?.interactions?.length).toBe(1);
  });

  it("syncs to another copy of the file", () => {
    const a = fresh(new Y.Doc(), "a");
    const { link, about, home } = site(a.doc, a.pageId);
    const b = new CanvasDoc(new Y.Doc(), { origin: "b" });
    Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.doc.ydoc));
    setInteractions(a.doc, link, click(about));
    setFlowStart(a.doc, home, { name: "Website" });
    setPresentation(a.doc, home, { device: "desktop", background: "#1D1D1D" });
    Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.doc.ydoc));
    expect(b.node(link)?.interactions).toEqual(a.doc.node(link)?.interactions);
    expect(b.node(home)?.flowStart).toEqual({ name: "Website" });
    expect(b.node(home)?.presentation).toEqual({ device: "desktop", background: "#1D1D1D" });
  });

  it("keeps duplicated frames pointing inside the copy", () => {
    const { doc, pageId } = fresh();
    const { home, hero, link, about } = site(doc, pageId);
    setInteractions(doc, link, [
      { trigger: { type: "click" }, actions: [{ type: "scrollTo", destinationId: hero }] },
      { trigger: { type: "key", key: "a" }, actions: [{ type: "navigate", destinationId: about }] },
    ]);
    const { ids, idMap } = doc.duplicateNodes([home]);
    const copiedLink = idMap[link] as string;
    expect(ids).toHaveLength(1);
    const actions = doc.node(copiedLink)?.interactions?.map((interaction) => interaction.actions[0]);
    expect(actions?.[0]).toMatchObject({ type: "scrollTo", destinationId: idMap[hero] });
    // About wasn't copied, so the copy still goes to it.
    expect(actions?.[1]).toMatchObject({ type: "navigate", destinationId: about });
  });

  it("keeps prototype fields in snapshots and restores them", () => {
    const { doc, pageId } = fresh();
    const { home, link, about, nav } = site(doc, pageId);
    setInteractions(doc, link, click(about));
    setFlowStart(doc, home, {});
    setScrollBehavior(doc, [nav], { position: "fixed" });
    setScrollBehavior(doc, [home], { overflow: "vertical" });
    const snapshot = toSnapshot(doc);
    const copy = new CanvasDoc(docFromSnapshot(snapshot));
    expect(copy.node(link)?.interactions).toEqual(doc.node(link)?.interactions);
    expect(copy.node(home)?.flowStart).toEqual({ name: "Flow 1" });
    setInteractions(doc, link, []);
    setScrollBehavior(doc, [nav], null);
    restoreSnapshot(doc, snapshot);
    expect(doc.node(link)?.interactions?.length).toBe(1);
    expect(doc.node(nav)?.scroll).toEqual({ position: "fixed" });
    expect(doc.node(home)?.scroll).toEqual({ overflow: "vertical" });
  });
});

describe("scroll, flows and presentation", () => {
  it("merges scroll behaviour and drops the defaults", () => {
    const { doc, pageId } = fresh();
    const { nav } = site(doc, pageId);
    setScrollBehavior(doc, [nav], { position: "sticky" });
    setScrollBehavior(doc, [nav], { overflow: "horizontal" });
    expect(doc.node(nav)?.scroll).toEqual({ position: "sticky", overflow: "horizontal" });
    setScrollBehavior(doc, [nav], { position: "scroll", overflow: "none" });
    expect(doc.node(nav)?.scroll).toBeUndefined();
    expect(() => setScrollBehavior(doc, [nav], { position: "floating" as never })).toThrow(/scroll position/);
  });

  it("lists flows in reading order and starts from the right frame", () => {
    const { doc, pageId } = fresh();
    const { home, about, menu, link } = site(doc, pageId);
    expect(startingFrame(doc, pageId)).toBe(home);
    setFlowStart(doc, about, { name: "Second" });
    setFlowStart(doc, home, { name: "  Website  ", description: "The marketing site" });
    expect(listFlows(doc, pageId).map((flow) => flow.name)).toEqual(["Website", "Second"]);
    expect(listFlows(doc)[0]).toEqual({ id: home, name: "Website", description: "The marketing site", pageId });
    expect(startingFrame(doc, pageId, link)).toBe(home);
    expect(startingFrame(doc, pageId, menu)).toBe(menu);
    setFlowStart(doc, home, null);
    expect(startingFrame(doc, pageId)).toBe(about);
    expect(() => setFlowStart(doc, link, {})).toThrow(/top-level frames/);
  });

  it("stores a device and backdrop on top-level frames", () => {
    const { doc, pageId } = fresh();
    const { menu, nav } = site(doc, pageId);
    setPresentation(doc, menu, { device: "iphone14" });
    setPresentation(doc, menu, { background: "#000000" });
    expect(doc.node(menu)?.presentation).toEqual({ device: "iphone14", background: "#000000" });
    setPresentation(doc, menu, { device: "none" });
    expect(doc.node(menu)?.presentation).toEqual({ background: "#000000" });
    expect(() => setPresentation(doc, nav, { device: "ipad" })).toThrow(/top-level frames/);
  });
});

describe("interactions and components", () => {
  function buttonSet(doc: CanvasDoc, pageId: string) {
    const specs = ["State=Default", "State=Hover", "State=Pressed"].map((name, i) => ({
      type: "frame" as const,
      name,
      styles: { left: i * 200, top: 3000, display: "flex", padding: 8, backgroundColor: ["#111", "#333", "#555"][i] },
      children: [{ type: "text" as const, name: "Label", text: "Start" }],
    }));
    const mains = doc.insertSpecs(specs, { parentId: null, pageId }) as [string, string, string];
    for (const id of mains) createComponent(doc, [id]);
    const set = combineAsVariants(doc, mains, { name: "Button" });
    return { set, mains };
  }

  it("lets a variant change to another and instances inherit it", () => {
    const { doc, pageId } = fresh();
    const { home, about } = site(doc, pageId);
    const { mains } = buttonSet(doc, pageId);
    const [main, hover] = mains;
    setInteractions(doc, main, [{ trigger: { type: "hover" }, actions: [{ type: "changeTo", variantId: hover }] }]);
    const instance = createInstance(doc, main, { parentId: home });
    expect(doc.node(instance)?.interactions?.[0]?.actions[0]).toMatchObject({ type: "changeTo", variantId: hover });
    expect(ownInteractions(doc, instance)).toEqual([]);
    // The instance's own click comes first; the hover still comes from its main.
    setInteractions(doc, instance, click(about));
    expect(doc.node(instance)?.interactions?.map((interaction) => interaction.trigger.type)).toEqual([
      "click",
      "hover",
    ]);
    // Its own hover replaces the main's.
    setInteractions(doc, instance, [
      { trigger: { type: "hover" }, actions: [{ type: "changeTo", variantId: mains[2] }] },
    ]);
    expect(doc.node(instance)?.interactions).toHaveLength(1);
  });

  it("points a library instance's inherited change to at the library's variant, so hover works there", () => {
    const lib = fresh();
    const { mains } = buttonSet(lib.doc, lib.pageId);
    const [main, hover] = mains;
    setInteractions(lib.doc, main, [{ trigger: { type: "hover" }, actions: [{ type: "changeTo", variantId: hover }] }]);
    // A header in the library holding a button: the nested button's hover points into the library too.
    const header = lib.doc.createArtboard(lib.pageId, { name: "Header", styles: { left: 0, top: 4000 } });
    createInstance(lib.doc, main, { parentId: header });
    createComponent(lib.doc, [header]);
    const app = fresh();
    const { home } = site(app.doc, app.pageId);
    applyLibrary(app.doc, buildLibrary(lib.doc, { fileId: "libfile", name: "Kit", version: 1, publishedAt: 1 }));
    const instance = createInstance(app.doc, `libfile:${main}`, { parentId: home });
    const action = app.doc.node(instance)?.interactions?.[0]?.actions[0];
    expect(action).toMatchObject({ type: "changeTo", variantId: `libfile:${hover}` });
    swapInstance(app.doc, instance, (action as { variantId: string }).variantId);
    expect(app.doc.node(instance)?.instance?.componentId).toBe(`libfile:${hover}`);
    const headerInstance = createInstance(app.doc, `libfile:${header}`, { parentId: home });
    const [button] = app.doc.childIds(headerInstance) as [string];
    expect(app.doc.node(button)?.interactions?.[0]?.actions[0]).toMatchObject({ variantId: `libfile:${hover}` });
    swapInstance(app.doc, button, `libfile:${hover}`);
    expect(app.doc.node(button)?.instance?.componentId).toBe(`libfile:${hover}`);
    // Copied code finds the hover variant's styles too.
    const other = createInstance(app.doc, `libfile:${main}`, { parentId: home });
    expect(componentCode(app.doc, [other], "inline") ?? "").toMatch(/:hover \{ background-color: #333/);
  });

  it("refuses change to on layers without variants, and edits inside instances", () => {
    const { doc, pageId } = fresh();
    const { home, link } = site(doc, pageId);
    const { mains } = buttonSet(doc, pageId);
    const change = [{ trigger: { type: "click" }, actions: [{ type: "changeTo", variantId: mains[1] }] }];
    expect(() => setInteractions(doc, link, change)).toThrow(/instances of a component with variants/);
    const instance = createInstance(doc, mains[0], { parentId: home });
    expect(() =>
      setInteractions(doc, instance, [
        { trigger: { type: "click" }, actions: [{ type: "changeTo", variantId: home }] },
      ]),
    ).toThrow(/not a variant of Button/);
    const [label] = doc.childIds(instance) as [string];
    expect(() => setInteractions(doc, label, change)).toThrow(/Layers inside an instance/);
  });

  it("merges own and inherited interactions by trigger", () => {
    const own: Interaction[] = [{ id: "a", trigger: { type: "key", key: "k" }, actions: [{ type: "back" }] }];
    const main: Interaction[] = [
      { id: "b", trigger: { type: "key", key: "k" }, actions: [{ type: "closeOverlay" }] },
      { id: "c", trigger: { type: "key", key: "j" }, actions: [{ type: "closeOverlay" }] },
    ];
    expect(inheritInteractions(own, main)?.map((interaction) => interaction.id)).toEqual(["a", "c"]);
    expect(inheritInteractions(undefined, main)).toBe(main);
    expect(inheritInteractions(own, undefined)).toBe(own);
  });
});

describe("copied code", () => {
  it("turns links into anchors, scroll targets into anchors, and fixed layers into sticky ones", () => {
    const { doc, pageId } = fresh();
    const { home, about, link, nav, hero, menu } = site(doc, pageId);
    setInteractions(doc, link, click(about));
    setInteractions(doc, nav, [{ trigger: { type: "click" }, actions: [{ type: "scrollTo", destinationId: hero }] }]);
    setInteractions(doc, hero, [
      { trigger: { type: "click" }, actions: [{ type: "openOverlay", destinationId: menu }] },
    ]);
    setScrollBehavior(doc, [nav], { position: "fixed" });
    const code = toJsx(doc, [home]);
    expect(code).toMatch(/<a href="\/about" style=\{\{ whiteSpace: "pre-wrap" \}\}>About<\/a>/);
    // The nav (a <nav> from its name, semantics.ts) holds a link, so it scrolls on click rather than being one.
    expect(code).toMatch(
      /<nav onClick=\{\(\) => document\.getElementById\("hero"\)\?\.scrollIntoView\(\{ behavior: "smooth" \}\)\} style=\{\{ position: "sticky", top: "0px", zIndex: "10" \}\}>/,
    );
    expect(code).toMatch(/<div id="hero"/);
    expect(code).toMatch(/left out[\s\S]*Hero: on click, open overlay Menu/);
    const tailwind = toTailwindJsx(doc, [home]);
    expect(tailwind).toMatch(/<a href="\/about"/);
    expect(pagePath("Home")).toBe("/");
    expect(pagePath("Work Detail")).toBe("/work-detail");
  });

  it("sends an instance's link where its own click goes, over the href its main has", () => {
    const { doc, pageId } = fresh();
    const { home, about, nav } = site(doc, pageId);
    const [main] = doc.insertSpecs(
      [
        {
          type: "frame",
          name: "Nav link",
          styles: { left: 0, top: 3000 },
          children: [{ type: "text", name: "Label", text: "Link" }],
        },
      ],
      { parentId: null, pageId },
    ) as [string];
    setSemantics(doc, [main], { tag: "a", href: "/" });
    createComponent(doc, [main]);
    const going = createInstance(doc, main, { parentId: nav });
    const staying = createInstance(doc, main, { parentId: nav });
    setInteractions(doc, going, click(about));
    // A designer's own href on the instance still wins.
    setSemantics(doc, [staying], { href: "/pricing" });
    setInteractions(doc, staying, click(about));
    const code = toJsx(doc, [home]);
    expect(code).toMatch(/<a href="\/about"[^>]*>\s*<span[^>]*>Link/);
    expect(code).toMatch(/<a href="\/pricing"[^>]*>\s*<span[^>]*>Link/);
    expect(code).not.toMatch(/<a href="\/"[^>]*>\s*<span[^>]*>Link/);
    // As components, the link component takes the href as a prop instead of sitting in a second link.
    const components = componentCode(doc, [nav], "inline") ?? "";
    expect(components).toMatch(/function NavLink\(\{ href = "\/", style \}: NavLinkProps\)/);
    expect(components).toMatch(/<a [^>]*href=\{href\}>/);
    expect(components).toMatch(/<NavLink [^>]*href="\/about" \/>/);
    expect(components).toMatch(/<NavLink [^>]*href="\/pricing" \/>/);
    expect(components).not.toMatch(/display: "contents"/);
  });

  it("never puts a button component inside a link", () => {
    const { doc, pageId } = fresh();
    const { about, hero } = site(doc, pageId);
    const [inferred, chosen] = doc.insertSpecs(
      ["Start button", "Buy button"].map((name, i) => ({
        type: "frame" as const,
        name,
        styles: { left: i * 300, top: 3000, padding: 8 },
        children: [{ type: "text" as const, name: "Label", text: name }],
      })),
      // In a frame: a top-level layer is a page, never inferred to be a button.
      { parentId: doc.createArtboard(pageId, { name: "Components" }) },
    ) as [string, string];
    setSemantics(doc, [chosen], { tag: "button" });
    for (const id of [inferred, chosen]) createComponent(doc, [id]);
    const a = createInstance(doc, inferred, { parentId: hero });
    const b = createInstance(doc, chosen, { parentId: hero });
    setInteractions(doc, a, click(about));
    setInteractions(doc, b, click(about));
    const code = componentCode(doc, [hero], "inline") ?? "";
    expect(code).not.toMatch(/<a [^>]*display: "contents"/);
    // Only inferred to be a button: the usage renders its root as the link.
    expect(code).toMatch(/<StartButton [^>]*as="a"[^>]*href="\/about"/);
    expect(code).toMatch(/function StartButton\(\{ onClick, as: As = "button", href, style \}: StartButtonProps\)/);
    expect(code).toMatch(/<As type=\{As === "button" \? "button" : undefined\}/);
    // A chosen button stays a button and navigates on click.
    expect(code).toMatch(/<BuyButton [^>]*onClick=\{\(\) => window\.location\.assign\("\/about"\)\}/);
    expect(code).toMatch(/<button [^>]*onClick=\{onClick\}>/);
  });

  it("keeps a page's links, hover states and sticky header in its whole HTML document", () => {
    const { doc, pageId } = fresh();
    const { home, about, link, nav, hero, menu } = site(doc, pageId);
    setInteractions(doc, link, click(about));
    setInteractions(doc, hero, [
      { trigger: { type: "click" }, actions: [{ type: "openOverlay", destinationId: menu }] },
    ]);
    setScrollBehavior(doc, [nav], { position: "fixed" });
    const mains = doc.insertSpecs(
      ["State=Default", "State=Hover"].map((name, i) => ({
        type: "frame" as const,
        name,
        styles: { left: i * 200, top: 3000, padding: 8, backgroundColor: i ? "#296FF0" : "#111111" },
      })),
      { parentId: null, pageId },
    ) as [string, string];
    for (const id of mains) createComponent(doc, [id]);
    combineAsVariants(doc, mains, { name: "Button" });
    setInteractions(doc, mains[0], [
      { trigger: { type: "hover" }, actions: [{ type: "changeTo", variantId: mains[1] }] },
    ]);
    const button = createInstance(doc, mains[0], { parentId: hero });
    setInteractions(doc, button, click(about));
    const page = toHtmlDocument(doc, home);
    expect(page).toMatch(/<a href="\/about"[^>]*>About<\/a>/);
    // The button's own click makes it a link, with its main's hover as a class and a rule in the head.
    expect(page).toMatch(/<a href="\/about" class="[^"]*hover-1"/);
    // A keyboard focus shows what hovering shows, as on a published site.
    expect(page).toMatch(
      /<style>[\s\S]*\.hover-1:hover, \.hover-1:focus-visible \{ background-color: #296FF0 !important; \}[\s\S]*<\/style>/,
    );
    expect(page).toMatch(/position: sticky/);
    expect(page).toMatch(/<!-- Prototype interactions left out[\s\S]*Hero: on click, open overlay Menu[\s\S]*-->/);
    // HTML, not JSX.
    expect(page).not.toMatch(/className=|onClick=|style=\{\{/);
    // A framework's page module renders the hover rules itself, so it works as pasted.
    for (const framework of ["next", "tanstack"] as const) {
      const module = withFrameMetadata(doc, home, toJsx(doc, [home]), framework);
      expect(module).toMatch(/return \(\n {4}<>[\s\S]*<style>\{prototypeStyles\}<\/style>/);
      expect(module).not.toMatch(/Render <style>/);
      // With the tokens and the reset the HTML document has, so it draws as the canvas does.
      expect(module).toMatch(/<style>\{pageStyles\}<\/style>\n\s*<style>\{prototypeStyles\}<\/style>/);
      expect(module).toMatch(
        /const pageStyles = `[\s\S]*:where\(h1, h2, h3, h4, h5, h6, p, figure, blockquote\) \{ margin: 0;/,
      );
      // In a cascade layer under Tailwind 4's utilities, which an unlayered reset would beat.
      expect(module).toMatch(/@layer base \{\n {2}:where\(/);
    }
  });

  it("writes hover variants as CSS hover styles", () => {
    const { doc, pageId } = fresh();
    const { home, contact } = site(doc, pageId) as ReturnType<typeof site> & { contact?: string };
    void contact;
    const mains = doc.insertSpecs(
      ["State=Default", "State=Hover"].map((name, i) => ({
        type: "frame" as const,
        name,
        styles: { left: i * 200, top: 3000, padding: 8, backgroundColor: i ? "#296FF0" : "#111111" },
        children: [{ type: "text" as const, name: "Label", text: "Start" }],
      })),
      { parentId: null, pageId },
    ) as [string, string];
    for (const id of mains) createComponent(doc, [id]);
    combineAsVariants(doc, mains, { name: "Button" });
    setInteractions(doc, mains[0], [
      {
        trigger: { type: "hover" },
        actions: [{ type: "changeTo", variantId: mains[1], transition: { type: "smartAnimate", duration: 150 } }],
      },
    ]);
    const instance = createInstance(doc, mains[0], { parentId: home });
    const inline = componentCode(doc, [instance], "inline") ?? "";
    expect(inline).toMatch(/\.hover-1:hover \{ background-color: #296FF0 !important; \}/);
    expect(inline).toMatch(/\.hover-1 \{ transition: all 150ms/);
    expect(inline).toMatch(/className="hover-1"/);
    expect(inline.match(/\.hover-\d+:hover/g)).toHaveLength(1);
    const tailwind = componentCode(doc, [instance], "tailwind") ?? "";
    expect(tailwind).toMatch(/hover:bg-\[#296FF0\]/);
    expect(tailwind).not.toMatch(/left out/);
  });
});
