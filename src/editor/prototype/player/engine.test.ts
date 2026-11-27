import { CanvasDoc, combineAsVariants, createComponent, createInstance, publishPage, ShellDoc } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { PlayerEngine } from "./engine";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A Home frame holding an instance of a two variant button. */
function file() {
  const ydoc = new Y.Doc();
  const doc = new CanvasDoc(ydoc);
  const pageId = doc.ensurePage();
  const home = doc.createArtboard(pageId, { name: "Home", styles: { width: 1440, height: 900 } });
  const mains = doc.insertSpecs(
    ["State=Default", "State=Hover"].map((name, i) => ({
      type: "frame" as const,
      name,
      styles: { left: i * 200, top: 2000, backgroundColor: ["#111111", "#333333"][i] },
    })),
    { parentId: null, pageId },
  ) as [string, string];
  for (const id of mains) createComponent(doc, [id]);
  combineAsVariants(doc, mains, { name: "Button" });
  const button = createInstance(doc, mains[0], { parentId: home });
  return { ydoc, doc, pageId, home, mains, button };
}

describe("the player's fork", () => {
  it("keeps following the file and drawing its own variant changes after React runs its effect twice", async () => {
    const { ydoc, doc, pageId, home, mains, button } = file();
    const engine = new PlayerEngine(ydoc, pageId, home);
    // Development runs the effect, its cleanup and the effect again.
    engine.resume();
    engine.dispose();
    engine.resume();
    doc.rename(home, "Home page");
    await settle();
    expect(engine.store.node(home)?.name).toBe("Home page");
    engine.changeTo(button, mains[1], { type: "instant", duration: 0, easing: "linear" });
    await settle();
    expect(engine.store.node(button)?.styles.backgroundColor).toBe("#333333");
    // The live file keeps its variant.
    expect(doc.node(button)?.instance?.componentId).toBe(mains[0]);
    engine.dispose();
  });

  it("follows a link to a frame on another page of a paged file: that page loads and plays, and Back returns", async () => {
    const shell = new ShellDoc(new Y.Doc());
    const writer = new CanvasDoc(new Y.Doc(), { shell });
    writer.createPage("One", { id: "p1" });
    writer.createPage("Two", { id: "p2" });
    const pages = { p1: new Y.Doc(), p2: new Y.Doc() };
    const one = new CanvasDoc(pages.p1, { shell, pageId: "p1" });
    const two = new CanvasDoc(pages.p2, { shell, pageId: "p2" });
    const start = one.createArtboard("p1", { name: "Start", styles: { width: 400, height: 300 } });
    const end = two.createArtboard("p2", { name: "End", styles: { width: 400, height: 300 } });
    publishPage(shell, one, "p1");
    publishPage(shell, two, "p2");
    const loaded: string[] = [];
    const engine = new PlayerEngine(pages.p1, "p1", start, shell.ydoc, async (pageId) => {
      loaded.push(pageId);
      return pages[pageId as "p1" | "p2"];
    });
    engine.resume();
    expect(engine.pageOfFrame(end)).toBe("p2");
    const instant = { type: "instant" as const, duration: 0, easing: "linear" as const };
    engine.navigate(end, instant);
    await settle();
    expect(loaded).toEqual(["p2"]);
    expect(engine.pageId).toBe("p2");
    expect(engine.view.screen.frameId).toBe(end);
    expect(engine.store.node(end)?.name).toBe("End");
    // The new page keeps following its live doc.
    two.rename(end, "The end");
    await settle();
    expect(engine.store.node(end)?.name).toBe("The end");
    engine.back();
    await settle();
    expect(engine.pageId).toBe("p1");
    expect(engine.view.screen.frameId).toBe(start);
    engine.dispose();
  });

  it("catches up on edits made while it was disposed", async () => {
    const { ydoc, doc, pageId, home } = file();
    const engine = new PlayerEngine(ydoc, pageId, home);
    engine.dispose();
    doc.rename(home, "Renamed meanwhile");
    engine.resume();
    await settle();
    expect(engine.store.node(home)?.name).toBe("Renamed meanwhile");
    engine.dispose();
  });
});
