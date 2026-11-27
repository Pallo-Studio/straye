import { describe, expect, it } from "vitest";
import { shortAgo } from "../editor/comments/time";
import { edited, expiresIn, lastSeen, relativeTime } from "./format";

const now = Date.UTC(2026, 8, 30, 12);
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

describe("dates, in the designs' words", () => {
  it("reads relative for the last week, then month and day", () => {
    expect(relativeTime(now - 10_000, now)).toBe("Just now");
    expect(relativeTime(now - 20 * MIN, now)).toBe("20 minutes ago");
    expect(relativeTime(now - 60 * MIN, now)).toBe("1 hour ago");
    expect(relativeTime(now - DAY, now)).toBe("Yesterday");
    expect(relativeTime(now - 3 * DAY, now)).toBe("3 days ago");
    expect(relativeTime(Date.UTC(2026, 8, 12, 12), now)).toBe("Sep 12");
  });

  it("phrases file cards, last seen and invite expiry", () => {
    expect(edited(now - 20 * MIN, now)).toBe("Edited 20 minutes ago");
    expect(edited(now - DAY, now)).toBe("Edited yesterday");
    expect(edited(Date.UTC(2026, 8, 12, 12), now)).toBe("Edited Sep 12");
    expect(lastSeen(now - MIN, now)).toBe("Now");
    expect(lastSeen(now - 2 * 60 * MIN, now)).toBe("2 hours ago");
    expect(expiresIn(now + 5 * DAY + MIN, now)).toBe("expires in 5 days");
    expect(expiresIn(now + 7 * DAY - MIN, now)).toBe("expires in 7 days");
    expect(expiresIn(now + 2 * 60 * MIN, now)).toBe("expires today");
    expect(expiresIn(now - 1, now)).toBe("expired");
  });
});

describe("comment times", () => {
  it("shorten like the boards", () => {
    const now = new Date(2026, 8, 30, 12).getTime();
    expect(shortAgo(now - 10_000, now)).toBe("now");
    expect(shortAgo(now - 5 * 60_000, now)).toBe("5m");
    expect(shortAgo(now - 2 * 3_600_000, now)).toBe("2h");
    expect(shortAgo(now - 30 * 3_600_000, now)).toBe("Yesterday");
    expect(shortAgo(now - 3 * 86_400_000, now)).toBe("3d");
    expect(shortAgo(new Date(2026, 8, 12).getTime(), now)).toBe("Sep 12");
  });
});
