import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  buildLibrary,
  combineAsVariants,
  createComponent,
  createInstance,
  instanceCount,
  instancesOf,
  libraryUsage,
  listComponents,
  setSlot,
  swapInstance,
} from "./component-ops";
import { CanvasDoc } from "./doc";
import {
  advanceMark,
  applyPublication,
  applyRenames,
  catchUpRenames,
  deleteAcrossPages,
  detachInstancesOf,
  followRenames,
  headMark,
  isManifest,
  joinSnapshot,
  logRename,
  mainsOf,
  markRenamesCaughtUp,
  moveToPage,
  owedRenames,
  type PageSnapshot,
  pageDocFromSnapshot,
  pageMetaOf,
  pagePublication,
  pageSnapshotHash,
  pageSnapshotKey,
  pendingRenames,
  publishPage,
  recordRename,
  refreshShell,
  renameMarkOf,
  shellFromSnapshot,
  splitSnapshot,
  type TokenRename,
  toManifest,
  toPageSnapshot,
  toShellSnapshot,
} from "./paged";
import { setFlowStart } from "./prototype";
import { fontFamilies, renderNodeMarkup } from "./render";
import { setPageSeo } from "./semantics-ops";
import { ShellDoc } from "./shell";
import { docFromSnapshot, type Snapshot, toSnapshot } from "./snapshot";

/**
 * A three-page file built the way the editor builds one. Components holds the mains: a Button, a Card nesting a
 * Button and holding a slot, a Chip set of two variants, and a Badge main inside a frame. Home uses them all from
 * another page, with overrides, slot content and a swap; About has a Footer main nesting a Button, which Home also
 * uses, so mains reach across pages both ways.
 */
function file() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  const components = doc.ensurePage();
  doc.renamePage(components, "Components");
  const home = doc.createPage("Home");
  const about = doc.createPage("About");
  doc.createTokens([
    { name: "color-brand", type: "color", light: "#296FF0", dark: "#5B8FF5" },
    { name: "color-ink", type: "color", light: "var(--color-brand)", dark: "#eee" },
    { name: "font-body", type: "fontFamily", light: "Inter, sans-serif" },
  ]);

  const [button, cardMain, small, large, library] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Button",
        styles: { left: 0, top: 0, display: "flex", gap: 8, padding: 12, backgroundColor: "var(--color-brand)" },
        children: [
          { type: "frame", name: "Icon", styles: { width: 16, height: 16, backgroundColor: "#fff" } },
          {
            type: "text",
            name: "Label",
            text: "Click me",
            styles: { color: "var(--color-ink)", fontFamily: "var(--font-body)" },
          },
        ],
      },
      {
        type: "frame",
        name: "Card",
        styles: { left: 0, top: 200, display: "flex", flexDirection: "column", padding: 16 },
        children: [
          { type: "text", name: "Title", text: "Plan", styles: { fontFamily: "Geist" } },
          {
            type: "frame",
            name: "Content",
            styles: { display: "flex" },
            children: [{ type: "text", text: "Default" }],
          },
        ],
      },
      {
        type: "frame",
        name: "Size=Small",
        styles: { left: 0, top: 500, padding: 4 },
        children: [{ type: "text", name: "Label", text: "S" }],
      },
      {
        type: "frame",
        name: "Size=Large",
        styles: { left: 200, top: 500, padding: 12 },
        children: [{ type: "text", name: "Label", text: "L" }],
      },
      {
        type: "frame",
        name: "Library",
        styles: { left: 600, top: 0, width: 400, height: 400 },
        children: [
          {
            type: "frame",
            name: "Badge",
            styles: { position: "absolute", left: 20, top: 20, padding: 4, backgroundColor: "#f50" },
            children: [{ type: "text", name: "Count", text: "3" }],
          },
        ],
      },
    ],
    { parentId: null, pageId: components },
  ) as [string, string, string, string, string];
  for (const id of [button, cardMain, small, large]) createComponent(doc, [id]);
  const [cardTitle, slot] = doc.childIds(cardMain) as [string, string];
  setSlot(doc, [slot], { name: "Content" });
  const nested = createInstance(doc, button, { parentId: cardMain });
  const chip = combineAsVariants(doc, [small, large], { name: "Chip" });
  const badge = doc.childIds(library)[0] as string;
  createComponent(doc, [badge]);
  const label = doc.childIds(button)[1] as string;

  // About: a Footer main nesting a Button, and a plain Button.
  const [footer] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Footer",
        styles: { left: 0, top: 0, display: "flex", padding: 24 },
        children: [{ type: "text", name: "Legal", text: "© Straye" }],
      },
    ],
    { parentId: null, pageId: about },
  ) as [string];
  createComponent(doc, [footer]);
  const footerButton = createInstance(doc, button, { parentId: footer });
  doc.setText(`${footerButton};${label}`, "Contact");
  const aboutBoard = doc.createArtboard(about, { name: "About", styles: { width: 800, height: 600 } });
  const aboutButton = createInstance(doc, button, { parentId: aboutBoard });

  // Home: a page design using everything from the other two pages.
  const board = doc.createArtboard(home, { name: "Home", styles: { width: 1200, height: 900 } });
  setPageSeo(doc, board, { title: "Straye, a studio for product design" });
  setFlowStart(doc, board, { name: "Main" });
  const pricing = doc.createArtboard(home, { name: "Pricing", styles: { width: 1200, height: 900 } });
  const card = createInstance(doc, cardMain, { parentId: board });
  doc.setText(`${card};${cardTitle}`, "Pro");
  doc.setText(`${card};${nested};${label}`, "Upgrade");
  doc.updateStyles(`${card};${nested}`, { backgroundColor: "var(--color-ink)" });
  doc.insertSpecs([{ type: "text", text: "Mine", styles: { fontFamily: "Lora" } }], { parentId: `${card};${slot}` });
  const chipInstance = createInstance(doc, doc.childIds(chip)[1] as string, { parentId: board });
  const badgeInstance = createInstance(doc, badge, { parentId: board });
  const footerInstance = createInstance(doc, footer, { parentId: pricing });
  const swapped = createInstance(doc, cardMain, { parentId: pricing });
  swapInstance(doc, `${swapped};${nested}`, badge);

  return {
    doc,
    pages: { components, home, about },
    mains: { button, cardMain, chip, small, large, badge, footer },
    label,
    nested,
    boards: { board, pricing, aboutBoard, library },
    instances: { card, chipInstance, badgeInstance, footerInstance, swapped, aboutButton, footerButton },
  };
}

/** The same file opened as a shell plus one doc per page, as per-page rooms would hold it. */
function paged(snapshot: Snapshot) {
  const split = splitSnapshot(JSON.parse(JSON.stringify(snapshot)));
  const shell = shellFromSnapshot(split.shell);
  const docs = new Map<string, CanvasDoc>();
  for (const page of split.pages.values()) docs.set(page.pageId, pageDocFromSnapshot(page, shell, { origin: "test" }));
  return { split, shell, docs, page: (id: string) => docs.get(id) as CanvasDoc };
}

/** Joins a paged file back into a whole-file snapshot. */
function joined(shell: ShellDoc, docs: Map<string, CanvasDoc>): Snapshot {
  return joinSnapshot(
    toShellSnapshot(shell),
    [...docs].map(([id, doc]) => toPageSnapshot(doc, id)),
  );
}

/** Node order isn't part of a snapshot's meaning; compare by id. */
const normal = (snapshot: Snapshot) => ({
  ...snapshot,
  nodes: [...snapshot.nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
});

/** What a top-level node draws: its markup, node ids and all, and the fonts it asks for. */
const drawn = (doc: CanvasDoc, id: string) => ({ markup: renderNodeMarkup(doc, id), fonts: fontFamilies(doc, [id]) });

/** The same without node ids, for layers detaching gave new ones. */
const look = (doc: CanvasDoc, id: string) => {
  const { markup, fonts } = drawn(doc, id);
  return { markup: markup.replace(/ data-node-id="[^"]*"/g, ""), fonts };
};

const tops = (doc: CanvasDoc, pageId: string) => doc.childIds(null, pageId);

describe("splitting a file into a shell and pages", () => {
  it("joins back to exactly the file it came from", () => {
    const { doc } = file();
    const snapshot = toSnapshot(doc);
    const { shell, pages } = splitSnapshot(snapshot);
    expect(pages.size).toBe(3);
    expect(normal(joinSnapshot(shell, pages))).toEqual(normal(snapshot));
    // Through JSON, and through the shell's and pages' own docs, as rooms would store them.
    const stored = JSON.parse(JSON.stringify({ shell, pages: [...pages.values()] })) as {
      shell: typeof shell;
      pages: PageSnapshot[];
    };
    const reopened = shellFromSnapshot(stored.shell);
    const docs = new Map(stored.pages.map((page) => [page.pageId, pageDocFromSnapshot(page, reopened)]));
    expect(normal(joined(reopened, docs))).toEqual(normal(snapshot));
    expect(toShellSnapshot(reopened)).toEqual(shell);
    // And the joined snapshot opens as the same whole-file doc.
    expect(normal(toSnapshot(new CanvasDoc(docFromSnapshot(joinSnapshot(shell, pages)))))).toEqual(normal(snapshot));
  });

  it("puts each node on its own page's doc and every top main in the shell", () => {
    const { doc, pages, mains } = file();
    const { split, shell } = paged(toSnapshot(doc));
    for (const page of split.pages.values()) expect(page.nodes.every((node) => node.pageId === page.pageId)).toBe(true);
    expect(Object.keys(split.shell.mains).sort()).toEqual(
      [mains.button, mains.cardMain, mains.chip, mains.badge, mains.footer].sort(),
    );
    // The set's entry holds its variants; the Badge, inside a frame, has its own.
    expect(shell.main(mains.large)).toMatchObject({ key: mains.chip, pageId: pages.components });
    expect(shell.main(mains.badge)).toMatchObject({ key: mains.badge, pageId: pages.components });
    expect(shell.main(mains.footer)?.pageId).toBe(pages.about);
    expect(split.shell.mains[mains.cardMain]?.nodes[0]?.id).toBe(mains.cardMain);
  });

  it("keeps nodes on a page the file doesn't list, rather than lose them", () => {
    const { doc, pages } = file();
    const snapshot = toSnapshot(doc);
    const lost = { ...(snapshot.nodes[0] as Snapshot["nodes"][number]), id: "lost", parentId: null, pageId: "gone" };
    const withLost = { ...snapshot, nodes: [...snapshot.nodes, lost] };
    const split = splitSnapshot(withLost);
    expect(split.pages.get("gone")?.nodes.map((node) => node.id)).toEqual(["lost"]);
    expect(normal(joinSnapshot(split.shell, split.pages))).toEqual(normal(withLost));
    expect(split.shell.pages.map((page) => page.id)).toEqual([pages.components, pages.home, pages.about]);
  });

  it("stores a version as a manifest whose unchanged pages keep their keys", async () => {
    const { doc, pages } = file();
    const first = splitSnapshot(toSnapshot(doc));
    const keys = async (split: typeof first) =>
      Object.fromEntries(
        await Promise.all(
          [...split.pages.values()].map(async (page) => [page.pageId, await pageSnapshotKey("f1", page)]),
        ),
      ) as Record<string, string>;
    const before = await keys(first);
    expect(before[pages.home]).toMatch(new RegExp(`^snapshots/f1/pages/${pages.home}/[0-9a-f]{64}\\.json$`));
    const manifest = JSON.parse(JSON.stringify(toManifest(first.shell, before)));
    expect(isManifest(manifest)).toBe(true);
    expect(isManifest(toSnapshot(doc))).toBe(false);
    // A manifest joins like a shell.
    expect(normal(joinSnapshot(manifest, first.pages))).toEqual(normal(toSnapshot(doc)));

    doc.setText(doc.childIds(doc.childIds(null, pages.about)[0] as string)[0] as string, "© Straye Studio");
    const after = await keys(splitSnapshot(toSnapshot(doc)));
    expect(after[pages.components]).toBe(before[pages.components]);
    expect(after[pages.home]).toBe(before[pages.home]);
    expect(after[pages.about]).not.toBe(before[pages.about]);
    expect(await pageSnapshotHash(first.pages.get(pages.home) as PageSnapshot)).toHaveLength(64);
  });
});

describe("instances whose main is on another page", () => {
  it("draw exactly as they do in the whole file", () => {
    const { doc, pages, instances } = file();
    const { page } = paged(toSnapshot(doc));
    for (const pageId of [pages.home, pages.about, pages.components]) {
      const one = page(pageId);
      expect(tops(one, pageId)).toEqual(tops(doc, pageId));
      for (const id of tops(doc, pageId)) expect(drawn(one, id)).toEqual(drawn(doc, id));
    }
    // Layer by layer too: the same virtual ids, the same nodes, through nested instances, slots and a swap.
    const home = page(pages.home);
    for (const id of [instances.card, instances.chipInstance, instances.badgeInstance, instances.swapped]) {
      expect(home.subtreeIds(id)).toEqual(doc.subtreeIds(id));
      for (const layer of doc.subtreeIds(id)) expect(home.node(layer)).toEqual(doc.node(layer));
    }
    expect(home.node(instances.footerInstance)?.instance?.missing).toBeUndefined();
    expect(home.subtreeIds(instances.footerInstance).map((id) => home.node(id)?.text)).toContain("Contact");
  });

  it("read the shell's tokens and pages, and list every page's components", () => {
    const { doc, pages } = file();
    const { page } = paged(toSnapshot(doc));
    const home = page(pages.home);
    expect(home.pages()).toEqual(doc.pages());
    expect(home.tokens()).toEqual(doc.tokens());
    const names = (list: ReturnType<typeof listComponents>) =>
      list.map((info) => `${info.pageId} ${info.ref} ${info.name} ${info.setId}`).sort();
    expect(names(listComponents(home))).toEqual(names(listComponents(doc)));
    expect(names(listComponents(page(pages.components)))).toEqual(names(listComponents(doc)));
  });

  it("redraw when the main's page republishes it", () => {
    const { doc, pages, mains, instances } = file();
    const { shell, page } = paged(toSnapshot(doc));
    const components = page(pages.components);
    const home = page(pages.home);
    const label = components.childIds(mains.small)[0] as string;
    expect(home.node(`${instances.chipInstance};${label}`)).toBeNull();
    const large = components.childIds(mains.large)[0] as string;
    expect(home.node(`${instances.chipInstance};${large}`)?.text).toBe("L");
    components.setText(large, "Large");
    // Not yet: the shell still has the old entry.
    expect(home.node(`${instances.chipInstance};${large}`)?.text).toBe("L");
    expect(publishPage(shell, components, pages.components)).toMatchObject({ set: [mains.chip], deleted: [] });
    expect(home.node(`${instances.chipInstance};${large}`)?.text).toBe("Large");
    // Publishing again with nothing changed writes nothing.
    expect(publishPage(shell, components, pages.components)).toEqual({ set: [], deleted: [], meta: false });
  });

  it("let shell writes from a page doc land in the page doc's origin, as one change", () => {
    const { doc, pages } = file();
    const { shell, page } = paged(toSnapshot(doc));
    const home = page(pages.home);
    const undo = new Y.UndoManager([shell.pagesArray, shell.tokensMap], { trackedOrigins: new Set(["test"]) });
    home.createPage("Blog");
    home.createTokens([{ name: "color-paper", type: "color", light: "#fff" }]);
    expect(shell.pages().map((each) => each.name)).toContain("Blog");
    undo.undo();
    undo.undo();
    expect(shell.pages().map((each) => each.name)).not.toContain("Blog");
    expect(home.token("color-paper")).toBeNull();
  });
});

describe("token renames across pages", () => {
  it("reach every page through the log, as one rename does in the whole file", () => {
    const { doc, pages } = file();
    const { shell, docs, page } = paged(toSnapshot(doc));
    const log: TokenRename[] = [];
    const applied = new Map<string, number>([...docs.keys()].map((id) => [id, 0]));
    // The page the rename is made on applies it at once and logs it.
    const renameOn = (pageId: string, from: string, to: string) => {
      const one = page(pageId);
      one.onTokenRename = (a, b) => {
        const entry = logRename(log, a, b);
        log.push(entry);
        applied.set(pageId, entry.seq);
      };
      one.setTokens([{ name: from, rename: to }]);
      one.onTokenRename = null;
    };
    renameOn(pages.components, "color-brand", "color-primary");
    // About is awake: its room is told, and applies what it hasn't yet before its own rename.
    expect(pendingRenames(log, applied.get(pages.about) ?? 0)).toEqual([
      { seq: 1, from: "color-brand", to: "color-primary" },
    ]);
    applied.set(pages.about, applyRenames(page(pages.about), log, applied.get(pages.about) ?? 0));
    renameOn(pages.about, "color-ink", "color-text");
    expect(log).toEqual([
      { seq: 1, from: "color-brand", to: "color-primary" },
      { seq: 2, from: "color-ink", to: "color-text" },
    ]);
    expect(applied.get(pages.about)).toBe(2);
    // Components is told about seq 2; Home was asleep and applies both when it loads.
    applied.set(pages.components, applyRenames(page(pages.components), log, applied.get(pages.components) ?? 0));
    applied.set(pages.home, applyRenames(page(pages.home), log, applied.get(pages.home) ?? 0));
    expect([...applied.values()]).toEqual([2, 2, 2]);

    // The same renames in the whole file.
    doc.setTokens([{ name: "color-brand", rename: "color-primary" }]);
    doc.setTokens([{ name: "color-ink", rename: "color-text" }]);
    expect(normal(joined(shell, docs))).toEqual(normal(toSnapshot(doc)));
    expect(JSON.stringify(joined(shell, docs))).not.toContain("--color-brand");
    // Applying again changes nothing.
    expect(applyRenames(page(pages.home), log, 2)).toBe(2);
  });

  it("follow a rename of a rename, in order", () => {
    const { doc, pages } = file();
    const { shell, docs, page } = paged(toSnapshot(doc));
    const log: TokenRename[] = [];
    const components = page(pages.components);
    components.onTokenRename = (a, b) => log.push(logRename(log, a, b));
    components.setTokens([{ name: "color-brand", rename: "color-blue" }]);
    components.setTokens([{ name: "color-blue", rename: "color-primary" }]);
    doc.setTokens([{ name: "color-brand", rename: "color-primary" }]);
    applyRenames(page(pages.home), log, 0);
    applyRenames(page(pages.about), log, 0);
    expect(normal(joined(shell, docs))).toEqual(normal(toSnapshot(doc)));
  });
});

describe("deleting a main other pages use", () => {
  /** Each page's top-level nodes as they draw, without ids (detaching makes new ones). */
  const looks = (doc: CanvasDoc, pageIds: string[]) =>
    Object.fromEntries(pageIds.map((pageId) => [pageId, tops(doc, pageId).map((id) => look(doc, id))]));

  it("detaches its instances on every page first, so each keeps what it showed", () => {
    const { doc, pages, mains, instances } = file();
    const { shell, docs, page } = paged(toSnapshot(doc));
    const all = [pages.components, pages.home, pages.about];
    expect(shell.pagesUsing([mains.button]).sort()).toEqual([pages.components, pages.about].sort());

    const opened: string[] = [];
    const result = deleteAcrossPages(shell, page(pages.components), [mains.button], (id) => {
      opened.push(id);
      return docs.get(id) ?? null;
    });
    doc.deleteNodes([mains.button]);

    // About held two instances (one inside the Footer main); Components detached its own inside the Card main.
    expect(opened).toEqual([pages.about]);
    expect(result.detached).toEqual({ [pages.about]: 2 });
    expect(shell.main(mains.button)).toBeNull();
    expect(page(pages.about).node(instances.aboutButton)?.instance).toBeUndefined();
    const merged = new Map([...docs].map(([id, one]) => [id, one]));
    const whole = new CanvasDoc(docFromSnapshot(joined(shell, merged)));
    expect(looks(whole, all)).toEqual(looks(doc, all));
    // Home still draws its Card and Footer, now from the republished entries holding plain layers.
    for (const id of tops(doc, pages.home)) expect(look(page(pages.home), id)).toEqual(look(doc, id));
    expect(shell.pageMeta(pages.about)?.usage[mains.button]).toBeUndefined();
  });

  it("changes nothing when a page using the main can't be opened", () => {
    const { doc, pages, mains } = file();
    const { shell, docs, page } = paged(toSnapshot(doc));
    const before = joined(shell, docs);
    expect(() => deleteAcrossPages(shell, page(pages.components), [mains.button], () => null)).toThrow(
      /couldn't be opened/,
    );
    expect(joined(shell, docs)).toEqual(before);
  });

  it("detaches only instances of the mains asked for", () => {
    const { doc, pages, mains, instances } = file();
    const { page } = paged(toSnapshot(doc));
    const home = page(pages.home);
    expect(detachInstancesOf(home, [mains.badge])).toEqual([instances.badgeInstance]);
    expect(home.node(instances.card)?.instance?.componentId).toBe(mains.cardMain);
  });
});

describe("page meta", () => {
  it("lists frames, fonts, instances by component and the node count", () => {
    const { doc, pages, mains, boards, instances } = file();
    const { split, shell, page } = paged(toSnapshot(doc));
    const home = split.shell.pageMeta[pages.home];
    expect(home?.frames).toEqual([
      { id: boards.board, name: "Home", path: "/", flags: ["flow", "seo"] },
      { id: boards.pricing, name: "Pricing", path: "/pricing", flags: [] },
    ]);
    expect(home?.fonts).toEqual(fontFamilies(doc, tops(doc, pages.home)).sort());
    expect(home?.fonts).toEqual(["Geist", "Inter", "Lora"]);
    expect(home?.usage).toEqual({
      [mains.cardMain]: 2,
      [mains.large]: 1,
      [mains.badge]: 1,
      [mains.footer]: 1,
    });
    for (const pageId of Object.values(pages))
      expect(split.shell.pageMeta[pageId]?.nodeCount).toBe(
        doc.allNodes().filter((node) => node.pageId === pageId).length,
      );

    const components = split.shell.pageMeta[pages.components];
    expect(components?.frames.map((frame) => [frame.name, frame.flags])).toEqual([
      ["Button", ["component"]],
      ["Card", ["component"]],
      ["Chip", ["set"]],
      ["Library", []],
    ]);
    expect(components?.usage).toEqual({ [mains.button]: 1 });
    expect(split.shell.pageMeta[pages.about]?.usage).toEqual({ [mains.button]: 2 });

    // A change bumps the rev once; publishing the same page again doesn't.
    const one = page(pages.home);
    one.deleteNodes([instances.badgeInstance]);
    expect(publishPage(shell, one, pages.home).meta).toBe(true);
    expect(shell.pageMeta(pages.home)).toMatchObject({ rev: 1, nodeCount: (home?.nodeCount ?? 0) - 1 });
    expect(shell.pageMeta(pages.home)?.usage[mains.badge]).toBeUndefined();
    expect(publishPage(shell, one, pages.home).meta).toBe(false);
    expect(shell.pageMeta(pages.home)?.rev).toBe(1);
    expect(pageMetaOf(one, pages.home, 7).rev).toBe(7);
  });

  it("mainsOf takes each top main's stored subtree, the top first", () => {
    const { doc, pages, mains } = file();
    const entries = mainsOf(doc, pages.components);
    expect(entries[mains.chip]?.nodes.map((node) => node.id)).toEqual(doc.rawSubtreeIds(mains.chip));
    expect(entries[mains.chip]?.nodes[0]?.id).toBe(mains.chip);
    expect(entries[mains.chip]?.nodes.map((node) => node.id)).toContain(mains.large);
    expect(entries[mains.cardMain]?.nodes.length).toBe(doc.rawSubtreeIds(mains.cardMain).length);
    expect(Object.keys(mainsOf(doc, pages.home))).toEqual([]);
  });
});

describe("the synced token rename log", () => {
  it("reaches every page from the shell's own log, made and read where the pages are open", () => {
    const { doc, pages } = file();
    const { shell, docs, page } = paged(toSnapshot(doc));
    for (const one of docs.values()) followRenames(one);
    // The log syncs with the shell: a second copy of the shell (another browser) sees the rename at once.
    const other = new ShellDoc(new Y.Doc());
    Y.applyUpdate(other.ydoc, Y.encodeStateAsUpdate(shell.ydoc));
    shell.ydoc.on("update", (update: Uint8Array) => Y.applyUpdate(other.ydoc, update));

    catchUpRenames(page(pages.components));
    page(pages.components).setTokens([{ name: "color-brand", rename: "color-primary" }]);
    expect(shell.renames()).toMatchObject([{ seq: 1, from: "color-brand", to: "color-primary" }]);
    expect(other.renames()).toEqual(shell.renames());
    // The page that renamed owes nothing; the others owe the rename.
    expect(owedRenames(shell.renames(), renameMarkOf(page(pages.components)))).toEqual([]);
    expect(owedRenames(shell.renames(), renameMarkOf(page(pages.about)))).toHaveLength(1);

    // About catches up before its own rename, as its room does on load.
    expect(catchUpRenames(page(pages.about))).toBe(1);
    page(pages.about).setTokens([{ name: "color-ink", rename: "color-text" }]);
    expect(catchUpRenames(page(pages.components))).toBe(1);
    expect(catchUpRenames(page(pages.home))).toBe(2);
    expect(catchUpRenames(page(pages.home))).toBe(0);
    expect(renameMarkOf(page(pages.home))?.seq).toBe(2);

    doc.setTokens([{ name: "color-brand", rename: "color-primary" }]);
    doc.setTokens([{ name: "color-ink", rename: "color-text" }]);
    expect(normal(joined(shell, docs))).toEqual(normal(toSnapshot(doc)));
  });

  it("applies two renames given the same seq by people renaming at once, each exactly once", () => {
    const log = [
      { seq: 1, from: "a", to: "b", id: "x" },
      { seq: 2, from: "c", to: "d", id: "q" },
      { seq: 2, from: "e", to: "f", id: "p" },
    ];
    expect(owedRenames(log, null).map((entry) => entry.id)).toEqual(["x", "p", "q"]);
    // A page that applied q before p arrived still owes p.
    const mark = advanceMark(null, [log[0], log[1]] as typeof log);
    expect(mark).toEqual({ seq: 2, ids: ["q"] });
    expect(owedRenames(log, mark).map((entry) => entry.id)).toEqual(["p"]);
    expect(owedRenames(log, advanceMark(mark, [log[2]] as typeof log))).toEqual([]);
    expect(headMark(log)).toEqual({ seq: 2, ids: ["p", "q"] });
  });

  it("leaves a new page, and an imported one, owing nothing", () => {
    const { doc, pages } = file();
    const { shell, page } = paged(toSnapshot(doc));
    recordRename(shell, "color-ink", "color-text");
    // A brand-new page has nothing to rename: it starts at the head of the log.
    const fresh = new CanvasDoc(new Y.Doc(), { shell, pageId: "new-page", origin: "test" });
    expect(catchUpRenames(fresh)).toBe(0);
    expect(renameMarkOf(fresh)).toEqual(headMark(shell.renames()));
    // A page whose nodes were just imported with today's names is marked caught up.
    markRenamesCaughtUp(page(pages.home));
    expect(catchUpRenames(page(pages.home))).toBe(0);
    expect(JSON.stringify(toPageSnapshot(page(pages.home), pages.home))).toContain("--color-ink");
  });

  it("travels with the shell's snapshot", () => {
    const { doc } = file();
    const { shell } = paged(toSnapshot(doc));
    expect(toShellSnapshot(shell).renames).toBeUndefined();
    recordRename(shell, "a", "b", "id1");
    const snapshot = toShellSnapshot(shell);
    expect(snapshot.renames).toEqual([{ seq: 1, from: "a", to: "b", id: "id1" }]);
    expect(shellFromSnapshot(snapshot).renames()).toEqual(snapshot.renames);
  });
});

describe("a page room's copy of the shell", () => {
  it("refreshes in place to match the shell, writing only what changed", () => {
    const { doc, pages, mains } = file();
    const { shell, page } = paged(toSnapshot(doc));
    const copy = shellFromSnapshot({ ...toShellSnapshot(shell), pageMeta: {} });
    const home = new CanvasDoc(page(pages.home).ydoc, { shell: copy, pageId: pages.home });
    const before = renderNodeMarkup(home, tops(home, pages.home)[0] as string);

    // The shell moves on: a token, a page name, a main republished from Components, a rename.
    page(pages.components).setTokens([{ name: "color-brand", light: "#ff0000" }]);
    page(pages.components).renamePage(pages.about, "Team");
    page(pages.components).updateStyles(mains.button, { padding: 20 });
    publishPage(shell, page(pages.components), pages.components);
    recordRename(shell, "x", "y", "id1");

    let writes = 0;
    copy.ydoc.on("update", () => writes++);
    refreshShell(copy, { ...toShellSnapshot(shell), pageMeta: {} });
    expect(writes).toBe(1);
    const { pageMeta: _meta, ...synced } = toShellSnapshot(shell);
    const { pageMeta: _copyMeta, ...refreshed } = toShellSnapshot(copy);
    expect(refreshed).toEqual(synced);
    expect(renderNodeMarkup(home, tops(home, pages.home)[0] as string)).not.toBe(before);
    // Nothing differs: nothing is written.
    refreshShell(copy, { ...toShellSnapshot(shell), pageMeta: {} });
    expect(writes).toBe(1);
  });
});

describe("a page's publication", () => {
  it("sends only mains that differ from the room's copy, and the shell drops mains the page no longer has", () => {
    const { doc, pages, mains } = file();
    const { shell, page } = paged(toSnapshot(doc));
    const components = page(pages.components);
    const unchanged = pagePublication(shell, components, pages.components);
    expect(unchanged.set).toEqual({});
    expect(unchanged.keys.sort()).toEqual(Object.keys(mainsOf(components, pages.components)).sort());

    components.updateStyles(mains.button, { padding: 20 });
    const stale = shellFromSnapshot(toShellSnapshot(shell));
    const changed = pagePublication(stale, components, pages.components);
    expect(Object.keys(changed.set)).toEqual([mains.button]);
    expect(applyPublication(shell, pages.components, changed)).toMatchObject({ set: [mains.button], deleted: [] });
    // Sent again from a stale copy, it writes nothing.
    expect(applyPublication(shell, pages.components, changed)).toEqual({ set: [], deleted: [], meta: false });

    components.deleteNodes([mains.chip]);
    const after = pagePublication(shell, components, pages.components);
    expect(applyPublication(shell, pages.components, after).deleted).toEqual([mains.chip]);
    expect(shell.mainsMap.has(mains.chip)).toBe(false);
  });
});

describe("moving layers to another page", () => {
  it("writes the target first with the same ids, then lets go of the source, and is idempotent", () => {
    const { doc, pages, boards } = file();
    const { shell, page } = paged(toSnapshot(doc));
    const home = page(pages.home);
    const about = page(pages.about);
    const ids = home.rawSubtreeIds(boards.pricing);
    const before = ids.map((id) => home.rawNode(id));

    expect(moveToPage(home, about, [boards.pricing])).toEqual([boards.pricing]);
    expect(ids.every((id) => !home.nodesMap.has(id))).toBe(true);
    expect(ids.map((id) => about.rawNode(id)?.pageId)).toEqual(ids.map(() => pages.about));
    expect(tops(about, pages.about).at(-1)).toBe(boards.pricing);
    // Same nodes, same ids: only the page (and the root's place in the list) changed.
    const after = ids.map((id) => about.rawNode(id));
    expect(after.map((node) => ({ ...node, pageId: "", index: "" }))).toEqual(
      before.map((node) => ({ ...node, pageId: "", index: "" })),
    );
    // Its instances still draw from mains on other pages.
    expect(look(about, boards.pricing).markup).toContain("© Straye");

    // Again: nothing left to move, nothing changes.
    const snapshot = joined(
      shell,
      new Map([
        [pages.home, home],
        [pages.about, about],
      ]),
    );
    expect(moveToPage(home, about, [boards.pricing])).toEqual([]);
    expect(
      joined(
        shell,
        new Map([
          [pages.home, home],
          [pages.about, about],
        ]),
      ),
    ).toEqual(snapshot);
  });

  it("finishes a move cut short after the target was written, without a second copy", () => {
    const { doc, pages, boards } = file();
    const { page } = paged(toSnapshot(doc));
    const home = page(pages.home);
    const about = page(pages.about);
    // The target got the nodes, but the source never let go of them (the tab closed in between): played here by
    // moving from a copy of the source, which leaves the source itself as it was.
    const copy = new CanvasDoc(new Y.Doc(), { shell: home.shell as ShellDoc, pageId: pages.home });
    Y.applyUpdate(copy.ydoc, Y.encodeStateAsUpdate(home.ydoc));
    moveToPage(copy, about, [boards.pricing]);
    expect(home.nodesMap.has(boards.pricing)).toBe(true);
    const count = about.nodesMap.size;
    const placed = about.rawNode(boards.pricing)?.index;

    expect(moveToPage(home, about, [boards.pricing])).toEqual([boards.pricing]);
    expect(about.nodesMap.size).toBe(count);
    expect(about.rawNode(boards.pricing)?.index).toBe(placed);
    expect(home.nodesMap.has(boards.pricing)).toBe(false);
  });

  it("puts a layer that sat inside a frame top-level on the target, in an empty spot", () => {
    const { doc, pages, boards } = file();
    const { page } = paged(toSnapshot(doc));
    const components = page(pages.components);
    const about = page(pages.about);
    const [badge] = components.rawChildIds(boards.library) as [string];
    moveToPage(components, about, [badge]);
    const moved = about.rawNode(badge);
    expect(moved?.parentId).toBeNull();
    expect(moved?.styles.position).toBeUndefined();
    expect(moved?.styles.left).toMatch(/px$/);
    expect(components.rawChildIds(boards.library)).toEqual([]);
  });

  it("refuses to place layers on another page inside a page doc", () => {
    const { doc, pages } = file();
    const { page } = paged(toSnapshot(doc));
    expect(() => page(pages.home).insertSpecs([{ type: "frame" }], { parentId: null, pageId: pages.about })).toThrow(
      /its own room/,
    );
  });
});

describe("whole-file reads on a page doc", () => {
  it("counts instances and library use on every page from the shell's meta", () => {
    const { doc, pages, mains } = file();
    const { page } = paged(toSnapshot(doc));
    const home = page(pages.home);
    expect(instanceCount(home, mains.button)).toBe(instancesOf(doc, mains.button).length);
    expect(instanceCount(home, mains.cardMain)).toBe(instancesOf(doc, mains.cardMain).length);
    expect(libraryUsage(home)).toEqual(libraryUsage(doc));
  });

  it("builds the same library from one page as from the whole file", () => {
    const { doc, pages } = file();
    const { page } = paged(toSnapshot(doc));
    const meta = { fileId: "lib", name: "UI", version: 1, publishedAt: 0 };
    const byId = (copy: { nodes: { id: string }[] }) =>
      [...copy.nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const whole = buildLibrary(doc, meta);
    for (const id of [pages.home, pages.components]) {
      const one = buildLibrary(page(id), meta);
      expect(byId(one)).toEqual(byId(whole));
      expect(one.tokens).toEqual(whole.tokens);
    }
  });
});
