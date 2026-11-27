import { describe, expect, it } from "vitest";
import { THUMBNAIL_FORMAT } from "~/lib/page-thumbnail";
import { thumbnailStale } from "./thumbnails";

describe("thumbnailStale", () => {
  const url = "/api/assets/thumbnails/f/0123456789abcdef01234567.webp";

  it("redraws a missing picture, one older than the last edit, and one of unknown age", () => {
    const format = THUMBNAIL_FORMAT;
    expect(thumbnailStale({ thumbnailUrl: null, thumbnailAt: null, thumbnailFormat: format, lastEditedAt: 1 })).toBe(
      true,
    );
    expect(thumbnailStale({ thumbnailUrl: url, thumbnailAt: 5, thumbnailFormat: format, lastEditedAt: 9 })).toBe(true);
    expect(thumbnailStale({ thumbnailUrl: url, thumbnailAt: null, thumbnailFormat: format, lastEditedAt: 9 })).toBe(
      true,
    );
    expect(thumbnailStale({ thumbnailUrl: url, thumbnailAt: 9, thumbnailFormat: format, lastEditedAt: 9 })).toBe(false);
  });

  it("redraws a fresh picture in an older format, like the first artboard alone, or of unknown format", () => {
    expect(thumbnailStale({ thumbnailUrl: url, thumbnailAt: 9, thumbnailFormat: 1, lastEditedAt: 9 })).toBe(true);
    // A deployment whose file list predates formats sends none.
    expect(thumbnailStale({ thumbnailUrl: url, thumbnailAt: 9, lastEditedAt: 9 })).toBe(true);
  });
});
