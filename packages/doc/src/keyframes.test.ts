import { describe, expect, it } from "vitest";
import {
  isKeyframesName,
  keyframesInStylesheet,
  keyframesRule,
  sanitizeKeyframes,
  setKeyframeAssetBases,
} from "./keyframes";

describe("sanitizeKeyframes", () => {
  it("keeps plain keyframes and writes them back canonically", () => {
    const out = sanitizeKeyframes(
      "from { opacity: 0; transform: translateY(10px) } 50%, 75% {opacity:.5} to { opacity: 1 }",
    );
    expect(out.errors).toEqual([]);
    expect(out.steps).toEqual([
      {
        offsets: [0],
        declarations: [
          ["opacity", "0"],
          ["transform", "translateY(10px)"],
        ],
      },
      { offsets: [50, 75], declarations: [["opacity", ".5"]] },
      { offsets: [100], declarations: [["opacity", "1"]] },
    ]);
    expect(out.css).toBe(
      "0% { opacity: 0; transform: translateY(10px); }\n50%, 75% { opacity: .5; }\n100% { opacity: 1; }",
    );
  });

  it("reads a whole @keyframes rule and its name", () => {
    const out = sanitizeKeyframes("@keyframes pop { 0% { scale: 0.5 } 100% { scale: 1 } }");
    expect(out.name).toBe("pop");
    expect(out.errors).toEqual([]);
    expect(out.steps).toHaveLength(2);
  });

  it("refuses @import, nested rules and bad selectors", () => {
    expect(sanitizeKeyframes('@import url("https://evil.test/x.css"); from { opacity: 0 }').errors).not.toEqual([]);
    expect(sanitizeKeyframes("@media screen { from { opacity: 0 } }").errors).not.toEqual([]);
    expect(sanitizeKeyframes("body { color: red }").errors[0]).toMatch(/isn't a keyframe/);
    expect(sanitizeKeyframes("120% { opacity: 0 }").errors[0]).toMatch(/isn't a keyframe/);
  });

  it("refuses url() to anywhere but the file's assets", () => {
    expect(sanitizeKeyframes("from { background-image: url(https://evil.test/a.png) }").errors[0]).toMatch(/assets/);
    expect(sanitizeKeyframes("from { background: url('//evil.test/a.png') }").errors[0]).toMatch(/assets/);
    expect(sanitizeKeyframes("from { background: url(javascript:alert(1)) }").errors).not.toEqual([]);
    expect(sanitizeKeyframes("from { background: url(data:text/html;base64,PHNjcmlwdD4=) }").errors).not.toEqual([]);
    expect(sanitizeKeyframes("from { background: url(/assets/files/a.png) }").errors).toEqual([]);
    expect(sanitizeKeyframes("from { background: url(/assets/../secret) }").errors).not.toEqual([]);
    expect(sanitizeKeyframes("from { background: url(data:image/png;base64,iVBORw0KGgo=) }").errors).toEqual([]);
    setKeyframeAssetBases(["https://assets.example.com"]);
    try {
      expect(sanitizeKeyframes('from { background: url("https://assets.example.com/f/a.png") }').errors).toEqual([]);
      expect(
        sanitizeKeyframes("from { background: url(https://assets.example.com.evil.test/a.png) }").errors,
      ).not.toEqual([]);
    } finally {
      setKeyframeAssetBases([]);
    }
  });

  it("refuses asset paths that percent escapes or dot segments lead out of the assets", () => {
    const escapes = [
      "url(/assets/%2e%2e/api/logout)",
      "url(/assets/%252e%252e/x)",
      "url(/assets/..%2fx)",
      "url(/assets/%2E%2E/x)",
      "url(/assets/a%2fb.png)",
      "url(/assets/.%2e/x)",
    ];
    for (const value of escapes)
      expect(sanitizeKeyframes(`from { background: ${value} }`).errors[0], value).toMatch(/assets/);
    setKeyframeAssetBases(["https://api.example.com/assets"]);
    try {
      expect(sanitizeKeyframes("from { background: url(https://api.example.com/assets/f/a.png) }").errors).toEqual([]);
      for (const value of [
        "url(https://api.example.com/assets/%2e%2e/api/logout)",
        "url(https://api.example.com/assets/%252e%252e/x)",
        "url(https://api.example.com/assets/..%2fx)",
      ])
        expect(sanitizeKeyframes(`from { background: ${value} }`).errors[0], value).toMatch(/assets/);
    } finally {
      setKeyframeAssetBases([]);
    }
  });

  it("says so when text follows the end of a whole @keyframes rule", () => {
    const out = sanitizeKeyframes("@keyframes pop { to { scale: 1 } } @import url(x.css)");
    expect(out.steps).toHaveLength(1);
    expect(out.errors).toEqual(['"@import url(x.css)" comes after the end of the keyframes rule.']);
    expect(sanitizeKeyframes("@keyframes pop { to { scale: 1 } }\n").errors).toEqual([]);
  });

  it("refuses expressions, escapes, image-set and denied properties", () => {
    const bad = [
      "from { width: expression(alert(1)) }",
      "from { background: u\\72l(https://evil.test) }",
      "from { background: image-set('https://evil.test/a.png' 1x) }",
      "from { behavior: url(/assets/x.htc) }",
      "from { -moz-binding: url(/assets/x.xml) }",
      "from { content: 'hi' }",
      "from { width: attr(data-x) }",
      "from { color: red; } } body { background: red } x {",
      "from { color: '</style><script>alert(1)</script>' }",
      "from { color: 'unterminated }",
      "from { width: calc(100% - (10px }",
      "from { color: red /* comment",
    ];
    for (const css of bad) {
      const out = sanitizeKeyframes(css);
      expect(out.errors, css).not.toEqual([]);
      expect(out.css).not.toMatch(/<|@|\\|expression|evil|binding|behavior/);
    }
  });

  it("keeps nested brackets in calc and colours", () => {
    const out = sanitizeKeyframes("to { width: calc((100% - 10px) / 2); color: color-mix(in oklab, red 40%, blue) }");
    expect(out.errors).toEqual([]);
  });

  it("drops !important and comments the way CSS does", () => {
    const out = sanitizeKeyframes("from { /* a */ opacity: 0 !important }");
    expect(out.errors).toEqual([]);
    expect(out.css).toBe("0% { opacity: 0; }");
  });

  it("names follow CSS identifiers and skip keywords", () => {
    expect(isKeyframesName("fade-in_2")).toBe(true);
    expect(isKeyframesName("none")).toBe(false);
    expect(isKeyframesName("2fast")).toBe(false);
    expect(isKeyframesName("a b")).toBe(false);
    expect(isKeyframesName("x}")).toBe(false);
    // Words the animation shorthand reads as timing, direction, fill or play state, and the easing ids.
    for (const word of ["linear", "ease-in-out", "step-end", "infinite", "both", "alternate-reverse", "paused"])
      expect(isKeyframesName(word), word).toBe(false);
    for (const id of ["easeOut", "easeInOutBack", "EASEIN"]) expect(isKeyframesName(id), id).toBe(false);
    expect(keyframesRule("bad}name", "from { opacity: 0 }")).toBe("");
  });

  it("reads @keyframes out of a pasted stylesheet", () => {
    const found = keyframesInStylesheet(
      ".card { color: red } @keyframes rise { from { translate: 0 20px } to { translate: 0 0 } } @-webkit-keyframes spin2 { to { rotate: 360deg } }",
    );
    expect(found.map((entry) => entry.name)).toEqual(["rise", "spin2"]);
    expect(found.every((entry) => entry.errors.length === 0)).toBe(true);
  });

  // The fuzz: random text built from the characters that matter to CSS and HTML parsing, and from pieces of real
  // attacks. Whatever comes in, what comes out must be safe inside <style>: no way to end the element, open another
  // rule, import, escape or load from elsewhere, and every block must close.
  it("never writes anything that can break out of the block or the <style> (fuzz)", () => {
    let seed = 0x5eed;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const pieces = [
      "from",
      "to",
      "50%",
      "{",
      "}",
      ";",
      ":",
      " ",
      "\n",
      "'",
      '"',
      "(",
      ")",
      "\\",
      "/*",
      "*/",
      "<",
      ">",
      "</style>",
      "<script>",
      "@import",
      "@keyframes x",
      "@media",
      "url(",
      "url(https://evil.test/a)",
      "url(/assets/a.png)",
      "expression(",
      "javascript:",
      "opacity",
      "color",
      "red",
      "translate(1px)",
      "calc(1px + 2px)",
      "var(--x)",
      "--x",
      "!important",
      "\u0000",
      " ",
      "&lt;",
      "behavior",
      "-moz-binding",
      ",",
      "0",
      "%",
    ];
    for (let run = 0; run < 4000; run++) {
      const length = 1 + Math.floor(random() * 30);
      let input = "";
      for (let i = 0; i < length; i++) input += pieces[Math.floor(random() * pieces.length)];
      const out = sanitizeKeyframes(input);
      const rule = keyframesRule("fuzz", input);
      const body = rule.replace(/^@keyframes fuzz \{/, "");
      for (const text of [out.css, body]) {
        expect(text, input).not.toMatch(/[<>\\@]|\/\*|expression|javascript|evil|binding|behavior/i);
        expect(text.includes(String.fromCharCode(0)), input).toBe(false);
        // Braces balance, and every block is one step: selector, declarations, close.
        let depth = 0;
        for (const char of text) {
          if (char === "{") depth++;
          if (char === "}") depth--;
          expect(depth, input).toBeGreaterThanOrEqual(text === body ? -1 : 0);
          expect(depth, input).toBeLessThanOrEqual(1);
        }
        expect(depth, input).toBe(text === body ? -1 : 0);
      }
      // What it keeps is stable: sanitizing its own output changes nothing and finds nothing wrong.
      const again = sanitizeKeyframes(out.css);
      expect(again.css, input).toBe(out.css);
      expect(again.errors, input).toEqual([]);
      // Quotes and brackets in kept values balance.
      for (const step of out.steps)
        for (const [, value] of step.declarations) {
          expect((value.match(/\(/g) ?? []).length, input).toBe((value.match(/\)/g) ?? []).length);
          expect((value.match(/"/g) ?? []).length % 2, input).toBe(0);
          expect((value.match(/'/g) ?? []).length % 2, input).toBe(0);
        }
    }
  });
});
