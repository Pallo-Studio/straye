import { describe, expect, it } from "vitest";
import { wordAt } from "./text-editor";

describe("wordAt (what a double click selects)", () => {
  const text = "Hello brave world";

  it("selects the word an offset falls in", () => {
    expect(wordAt(text, 8)).toEqual({ start: 6, end: 11 });
    expect(wordAt(text, 0)).toEqual({ start: 0, end: 5 });
  });

  it("selects the word just before an offset at its end", () => {
    expect(wordAt(text, 5)).toEqual({ start: 0, end: 5 });
    expect(wordAt(text, text.length)).toEqual({ start: 12, end: 17 });
  });

  it("puts a caret between words that aren't words", () => {
    expect(wordAt("one  — two", 5)).toEqual({ start: 5, end: 5 });
  });

  it("keeps apostrophes and accents inside a word", () => {
    expect(wordAt("It's café time", 9)).toEqual({ start: 5, end: 9 });
    expect(wordAt("don't stop", 2)).toEqual({ start: 0, end: 5 });
  });
});
