import { describe, expect, it } from "vitest";
import {
  areaNames,
  childPlacement,
  expandTracks,
  formatPlacement,
  normalizeGridStyles,
  parsePlacement,
  parseTracks,
  resizeTrack,
  resolvedSizes,
  serializeTracks,
  trackAt,
  trackCount,
  trackSpans,
  withTrackCount,
} from "./grid";
import { htmlToSpecs } from "./html";
import { stylesToTailwind } from "./tailwind";

describe("track lists", () => {
  it("parses and writes back fr, px, auto, minmax and repeat", () => {
    const css = "200px repeat(3, minmax(0, 1fr)) auto 2.5fr";
    const items = parseTracks(css);
    expect(items).toEqual([
      { kind: "px", value: 200 },
      { kind: "repeat", count: 3, tracks: [{ kind: "minmax", min: "0", max: { kind: "fr", value: 1 } }] },
      { kind: "auto" },
      { kind: "fr", value: 2.5 },
    ]);
    expect(serializeTracks(items)).toBe(css);
    expect(trackCount(css)).toBe(6);
  });

  it("keeps auto-fill and auto-fit repeats, whose count only the layout knows", () => {
    const css = "repeat(auto-fill, minmax(240px, 1fr))";
    expect(serializeTracks(parseTracks(css))).toBe(css);
    expect(expandTracks(parseTracks(css))).toBeNull();
    expect(trackCount("repeat(auto-fit, 120px)")).toBeNull();
  });

  it("drops line names and keeps what it can't model as written", () => {
    expect(serializeTracks(parseTracks("[full-start] 1fr [content] fit-content(200px) 10%"))).toBe(
      "1fr fit-content(200px) 10%",
    );
  });

  it("changes the track count", () => {
    expect(withTrackCount("repeat(3, minmax(0, 1fr))", 12)).toBe("repeat(12, minmax(0, 1fr))");
    expect(withTrackCount("200px 1fr", 4)).toBe("200px repeat(3, 1fr)");
    expect(withTrackCount("200px 1fr 1fr 1fr", 2)).toBe("200px 1fr");
    expect(withTrackCount(undefined, 3)).toBe("repeat(3, 1fr)");
    expect(withTrackCount("repeat(4, 1fr)", 1)).toBe("1fr");
  });
});

describe("track math", () => {
  it("trades fractions between two flexible tracks so the pair keeps its width", () => {
    // Three 1fr tracks of 200px: dragging the first edge 100px right gives 1.5fr and 0.5fr.
    expect(resizeTrack("repeat(3, 1fr)", 0, [200, 200, 200], 100)).toBe("1.5fr 0.5fr 1fr");
    expect(resizeTrack("1fr minmax(0, 1fr)", 0, [300, 300], -150)).toBe("0.5fr minmax(0, 1.5fr)");
  });

  it("grows a fixed track, and takes a fixed neighbour's size from a flexible one", () => {
    expect(resizeTrack("200px 1fr", 0, [200, 400], 40)).toBe("240px 1fr");
    expect(resizeTrack("1fr 200px", 0, [400, 200], 40)).toBe("1fr 160px");
    expect(resizeTrack("auto 1fr", 0, [120, 480], 30)).toBe("150px 1fr");
  });

  it("changes the repeated minimum of a list that fills its container", () => {
    expect(resizeTrack("repeat(auto-fill, minmax(200px, 1fr))", 1, [230, 230, 230], 20)).toBe(
      "repeat(auto-fill, minmax(250px, 1fr))",
    );
  });

  it("never lets a track collapse below a pixel", () => {
    expect(resizeTrack("1fr 1fr", 0, [100, 100], 500)).toBe("1.99fr 0.05fr");
    expect(resizeTrack("80px 1fr", 0, [80, 100], -500)).toBe("1px 1fr");
  });

  it("finds tracks from resolved sizes, gaps and padding", () => {
    const sizes = resolvedSizes("200px 200px 200px");
    expect(sizes).toEqual([200, 200, 200]);
    const spans = trackSpans(sizes, 24, 32);
    expect(spans[1]).toEqual({ start: 256, end: 456 });
    expect(trackAt(spans, 300)).toBe(1);
    // In a gap, the nearest track; outside, the first or last.
    expect(trackAt(spans, 240)).toBe(0);
    expect(trackAt(spans, 5000)).toBe(2);
    expect(trackAt([], 10)).toBe(-1);
  });
});

describe("child placement", () => {
  it("reads spans, start lines and start and end lines", () => {
    expect(parsePlacement(undefined)).toEqual({ start: null, span: 1 });
    expect(parsePlacement("span 2")).toEqual({ start: null, span: 2 });
    expect(parsePlacement("3")).toEqual({ start: 3, span: 1 });
    expect(parsePlacement("2 / span 3")).toEqual({ start: 2, span: 3 });
    expect(parsePlacement("1 / 4")).toEqual({ start: 1, span: 3 });
    expect(parsePlacement("auto")).toEqual({ start: null, span: 1 });
  });

  it("writes the shortest value, or none for plain auto placement", () => {
    expect(formatPlacement({ start: null, span: 1 })).toBeNull();
    expect(formatPlacement({ start: null, span: 2 })).toBe("span 2");
    expect(formatPlacement({ start: 4, span: 1 })).toBe("4");
    expect(formatPlacement({ start: 1, span: 6 })).toBe("1 / span 6");
  });

  it("reads longhands too", () => {
    expect(childPlacement({ gridColumnStart: "2", gridColumnEnd: "span 2", gridRow: "1" })).toEqual({
      column: { start: 2, span: 2 },
      row: { start: 1, span: 1 },
    });
  });

  it("lists area names in reading order", () => {
    expect(areaNames(`"hero hero side" ". cards side"`)).toEqual(["hero", "side", "cards"]);
  });
});

describe("grid in pasted HTML", () => {
  it("keeps grid containers, tracks, gaps, alignment and child placement", () => {
    const [grid] = htmlToSpecs(
      `<div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 24px; justify-items: center; grid-auto-flow: row dense">
        <div style="grid-column: 1 / span 2; grid-row-start: 2; grid-row-end: span 2">Wide</div>
        <span>One</span>
      </div>`,
    );
    expect(grid?.type).toBe("frame");
    expect(grid?.styles).toMatchObject({
      display: "grid",
      gridTemplateColumns: "repeat(3, 1fr)",
      gap: "24px",
      justifyItems: "center",
      gridAutoFlow: "row dense",
    });
    // Every child is an item of its own, spans included, as in a flex box.
    expect(grid?.children?.map((child) => child.text)).toEqual(["Wide", "One"]);
    expect(grid?.children?.[0]?.styles).toMatchObject({ gridColumn: "1 / span 2", gridRow: "2 / span 2" });
  });

  it("writes grid shorthands out as the longhands the inspector edits", () => {
    expect(normalizeGridStyles({ gridTemplate: "auto 1fr / 200px 1fr" })).toEqual({
      gridTemplateRows: "auto 1fr",
      gridTemplateColumns: "200px 1fr",
    });
    expect(normalizeGridStyles({ gridArea: "1 / 2 / 3 / 4" })).toEqual({ gridRow: "1 / 3", gridColumn: "2 / 4" });
    // Named areas stay as written.
    expect(normalizeGridStyles({ gridArea: "hero" })).toEqual({ gridArea: "hero" });
    const [inline] = htmlToSpecs(`<div style="display: inline-grid; grid-template-areas: 'a b'"></div>`);
    expect(inline?.styles).toMatchObject({ display: "grid", gridTemplateAreas: "'a b'" });
  });
});

describe("grid as Tailwind", () => {
  it("uses the scale classes where they say the same thing", () => {
    const { classes, rest } = stylesToTailwind({
      display: "grid",
      gridTemplateColumns: "repeat(12, minmax(0, 1fr))",
      gridAutoFlow: "row dense",
      gap: "24px",
      justifyItems: "center",
    });
    expect(classes).toEqual(["grid", "gap-6", "grid-cols-12", "grid-flow-row-dense", "justify-items-center"]);
    expect(rest).toEqual({});
  });

  it("keeps other track lists exact in brackets", () => {
    expect(stylesToTailwind({ gridTemplateColumns: "repeat(3, 1fr)" }).classes).toEqual(["grid-cols-[repeat(3,1fr)]"]);
    expect(stylesToTailwind({ gridTemplateRows: "200px auto 1fr" }).classes).toEqual(["grid-rows-[200px_auto_1fr]"]);
    expect(stylesToTailwind({ gridAutoRows: "minmax(0, 1fr)" }).classes).toEqual(["auto-rows-fr"]);
  });

  it("places children with span, start and end classes", () => {
    const place = (gridColumn: string) => stylesToTailwind({ gridColumn }).classes;
    expect(place("span 2")).toEqual(["col-span-2"]);
    expect(place("2 / span 3")).toEqual(["col-start-2", "col-span-3"]);
    expect(place("1 / 4")).toEqual(["col-start-1", "col-end-4"]);
    expect(place("1 / -1")).toEqual(["col-span-full"]);
    expect(place("3")).toEqual(["col-start-3"]);
    expect(stylesToTailwind({ gridRow: "span 2", justifySelf: "end" }).classes).toEqual([
      "row-span-2",
      "justify-self-end",
    ]);
  });
});
