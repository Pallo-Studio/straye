import { describe, expect, it } from "vitest";
import { AGENT_COLOR, colorFor, PRESENCE_COLORS, sanitizePresence } from "./presence-wire";

const person = { id: "user1", name: "Soren", kind: "person" as const };

describe("sanitizing presence", () => {
  it("takes identity from the token, not the browser", () => {
    const state = sanitizePresence(
      { user: { id: "admin", name: "Tamsin", kind: "agent", color: "#123456" }, page: "p1" },
      person,
    );
    expect(state?.user).toEqual({ id: "user1", name: "Soren", kind: "person", color: colorFor("user1") });
    expect(state?.page).toBe("p1");
  });

  it("drops what doesn't fit", () => {
    const state = sanitizePresence(
      {
        user: { color: "red", avatarUrl: "https://tracker.example/pixel.png" },
        cursor: { x: "1", y: 2 },
        selection: ["a", 3, "b"],
        viewport: { x: 0, y: 0, width: -1, height: 10 },
        working: { nodeIds: ["a"] },
      },
      person,
    );
    expect(state).toEqual({ user: { ...person, color: colorFor("user1") }, selection: ["a", "b"] });
    expect(sanitizePresence(null, person)).toBeNull();
    expect(sanitizePresence({ blob: "x".repeat(20_000) }, person)).toBeNull();
  });

  it("keeps same-site portraits, cursors and agents' working nodes", () => {
    const agent = sanitizePresence(
      { user: { avatarUrl: "/avatars/a.png" }, cursor: { x: 1, y: 2 }, working: { nodeIds: ["n1"] } },
      { id: "agent1", name: "Claude", kind: "agent" },
    );
    expect(agent).toMatchObject({
      user: { avatarUrl: "/avatars/a.png", kind: "agent" },
      cursor: { x: 1, y: 2 },
      working: { nodeIds: ["n1"] },
    });
    expect(sanitizePresence({ user: { avatarUrl: "//evil.example/x.png" } }, person)?.user.avatarUrl).toBeUndefined();
  });
});

describe("presence colours", () => {
  /** Hue in degrees, from a #rrggbb colour. */
  const hue = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    if (!d) return 0;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };

  it("keep violet for agents: no person wears a colour near it, whatever their browser claims", () => {
    const agentHue = hue(AGENT_COLOR);
    for (const color of PRESENCE_COLORS) {
      const distance = Math.min(Math.abs(hue(color) - agentHue), 360 - Math.abs(hue(color) - agentHue));
      // 45 degrees keeps blues and purples out; cyan, the nearest, sits near 60 away.
      expect(distance, color).toBeGreaterThan(45);
    }
    const claimed = sanitizePresence({ user: { color: AGENT_COLOR } }, person);
    expect(claimed?.user.color).not.toBe(AGENT_COLOR);
    expect(
      sanitizePresence({ user: { color: "#e5484d" } }, { id: "key", name: "Bot", kind: "agent" })?.user.color,
    ).toBe(AGENT_COLOR);
  });
});
