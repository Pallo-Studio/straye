import { describe, expect, it } from "vitest";
import { SpacingDragSession, spacingGrabRect, spacingZones, type Zone } from "./spacing-handles";

describe("spacing drag lifecycle", () => {
  const gapZones = (gap: number) =>
    spacingZones(
      { x: 0, y: 0, width: 300, height: 100 },
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [
        { x: 0, y: 0, width: 100, height: 100 },
        { x: 100 + gap, y: 0, width: 100, height: 100 },
      ],
      "x",
      gap,
      1,
    );
  const begin = () => {
    const session = new SpacingDragSession();
    session.current = {
      id: "frame",
      pointerId: 7,
      zone: gapZones(20)[0] as Zone,
      start: { x: 110, y: 50 },
      sides: [0, 0, 0, 0],
      gap: 20,
    };
    return session;
  };

  it("ends when a shrinking gap removes the captured grip, before the same grip returns", () => {
    const session = begin();
    expect(session.pointer(7, 1)?.gap).toBe(20);
    expect(session.reconcile({ id: "frame", zones: gapZones(5) })).toBe(true);
    expect(session.current).toBeNull();
    session.reconcile({ id: "frame", zones: gapZones(20) });
    expect(session.pointer(7, 0)).toBeNull();
    expect(session.pointer(7, 1)).toBeNull();
  });

  it("ends on lost capture and ignores later hover without a new press", () => {
    const session = begin();
    expect(session.end(7)).toBe(true);
    expect(session.pointer(7, 0)).toBeNull();
    expect(session.end(7)).toBe(false);
  });

  it("ignores other pointers and ends if the primary button was released elsewhere", () => {
    const session = begin();
    expect(session.pointer(8, 0)).toBeNull();
    expect(session.end(8)).toBe(false);
    expect(session.pointer(7, 1)?.gap).toBe(20);
    expect(session.pointer(7, 0)).toBeNull();
    expect(session.pointer(7, 1)).toBeNull();
  });

  it("ends when the selection changes or the handles are hidden", () => {
    const changed = begin();
    expect(changed.reconcile({ id: "other-frame", zones: gapZones(20) })).toBe(true);
    expect(changed.current).toBeNull();
    const hidden = begin();
    expect(hidden.reconcile(null)).toBe(true);
    expect(hidden.current).toBeNull();
  });
});

describe("spacing hit targets", () => {
  it("does not cover the artwork inside 96px padding at 1257% zoom", () => {
    const zoom = 12.57;
    const zones = spacingZones(
      { x: 0, y: 0, width: 390 * zoom, height: 722 * zoom },
      [0, 0, 0, 0],
      [12, 0, 96, 0],
      [],
      "y",
      0,
      zoom,
    );
    const bottom = zones.find((zone) => zone.kind === "bottom");
    expect(bottom).toBeDefined();
    if (!bottom) return;
    const grab = spacingGrabRect(bottom, "y");
    expect(grab.width).toBeLessThanOrEqual(24);
    expect(grab.height).toBeLessThanOrEqual(8);
    // The full padding highlight is still accurate, but does not own its pointer area.
    expect(bottom.rect.height).toBeCloseTo(96 * zoom - 4);
    const artwork = { x: 200, y: 722 * zoom - 280 };
    expect(
      artwork.x >= grab.x &&
        artwork.x <= grab.x + grab.width &&
        artwork.y >= grab.y &&
        artwork.y <= grab.y + grab.height,
    ).toBe(false);
  });

  it.each([0.25, 1, 12.57])("keeps vertical padding handles compact at zoom %s", (zoom) => {
    const zones = spacingZones(
      { x: 100, y: 100, width: 400 * zoom, height: 500 * zoom },
      [0, 0, 0, 0],
      [40, 40, 40, 40],
      [],
      "x",
      0,
      zoom,
    );
    for (const zone of zones) {
      const grab = spacingGrabRect(zone, "x");
      const vertical = zone.kind === "left" || zone.kind === "right";
      expect(grab.width).toBeLessThanOrEqual(vertical ? 8 : 24);
      expect(grab.height).toBeLessThanOrEqual(vertical ? 24 : 8);
      expect(grab.x).toBeGreaterThanOrEqual(zone.rect.x);
      expect(grab.y).toBeGreaterThanOrEqual(zone.rect.y);
      expect(grab.x + grab.width).toBeLessThanOrEqual(zone.rect.x + zone.rect.width);
      expect(grab.y + grab.height).toBeLessThanOrEqual(zone.rect.y + zone.rect.height);
    }
  });

  it("does not expand a tiny or overlapping gap across its children", () => {
    const zones = spacingZones(
      { x: 0, y: 0, width: 200, height: 100 },
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [
        { x: 0, y: 0, width: 100, height: 100 },
        { x: 99, y: 0, width: 100, height: 100 },
      ],
      "x",
      0,
      1,
    );
    expect(zones).toEqual([]);
  });

  it.each(["x", "y"] as const)("keeps a large %s gap selectable away from its grip", (axis) => {
    const grab = spacingGrabRect(
      { key: "gap0", kind: "gap", rect: { x: 20, y: 40, width: 800, height: 600 }, value: 80 },
      axis,
    );
    expect(grab.width).toBe(axis === "x" ? 8 : 24);
    expect(grab.height).toBe(axis === "x" ? 24 : 8);
    expect(grab.x + grab.width / 2).toBe(420);
    expect(grab.y + grab.height / 2).toBe(340);
  });
});
