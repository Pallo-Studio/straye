import { describe, expect, it } from "vitest";
import { isTransient } from "./transient";

describe("transient errors", () => {
  it("retries a backend restart or a dropped connection, not a real failure", () => {
    expect(
      isTransient(new Error('{"code":"ServiceUnavailable","message":"Service temporarily unavailable (Code: 04)"}')),
    ).toBe(true);
    expect(isTransient(new TypeError("Failed to fetch"))).toBe(true);
    expect(isTransient(new Error("You don't have access to this file."))).toBe(false);
    expect(isTransient("boom")).toBe(false);
  });
});
