import { describe, expect, it } from "vitest";
import { sanitizeSvg } from "./svg-sanitize";

describe("sanitizeSvg", () => {
  it("keeps what draws, with its case, ids, gradients and references", () => {
    const icon =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#f00"/></linearGradient></defs><path d="M4 4h16v16H4z" fill="url(#g)" stroke-width="2"/><use href="#g"/><text x="2" y="20">A &amp; B</text></svg>';
    expect(sanitizeSvg(icon)).toBe(icon);
  });

  it("drops event handlers however they are spelt, slashes and case included", () => {
    expect(sanitizeSvg('<svg viewBox="0 0 10 10"><image href="x"/onerror="alert(1)"/></svg>')).toBe(
      '<svg viewBox="0 0 10 10"><image href="x"/></svg>',
    );
    expect(sanitizeSvg("<svg/onload=alert(1)><rect/></svg>")).toBe("<svg><rect/></svg>");
    expect(sanitizeSvg('<svg><rect ONCLICK="alert(1)" width="2"/></svg>')).toBe('<svg><rect width="2"/></svg>');
  });

  it("drops links that run script, whether spelt with entities, tabs or a data URL", () => {
    for (const href of ["&#106;avascript:alert(1)", "java&#x09;script:alert(1)", " javascript:x", "data:text/html,x"])
      expect(sanitizeSvg(`<svg><a href="${href}"><rect/></a><a xlink:href="${href}"><rect/></a></svg>`)).toBe(
        "<svg><a><rect/></a><a><rect/></a></svg>",
      );
    expect(sanitizeSvg('<svg><a href="https://straye.dev"><rect/></a></svg>')).toBe(
      '<svg><a href="https://straye.dev"><rect/></a></svg>',
    );
    expect(sanitizeSvg('<svg><image href="data:image/png;base64,AAAA"/></svg>')).toBe(
      '<svg><image href="data:image/png;base64,AAAA"/></svg>',
    );
  });

  it("writes an entity it can't read as plain characters, so the browser can't read script into it", () => {
    expect(sanitizeSvg('<svg><a href="&#106avascript:alert(1)"><rect/></a></svg>')).toBe(
      '<svg><a href="&amp;#106avascript:alert(1)"><rect/></a></svg>',
    );
  });

  it("leaves out scripts, foreign content and animations that write a link or a handler, with their content", () => {
    expect(
      sanitizeSvg(
        '<svg><script>alert(1)</script><foreignObject><div><img src=x onerror=alert(1)></div></foreignObject><a><set attributeName="href" to="javascript:alert(1)"/><animate attributeName="onclick" values="alert(1)"></animate><rect/></a><animateTransform attributeName="transform" type="rotate" from="0" to="360"/></svg>',
      ),
    ).toBe('<svg><a><rect/></a><animateTransform attributeName="transform" type="rotate" from="0" to="360"/></svg>');
    expect(sanitizeSvg("<svg><iframe src=x></iframe><rect/><!-- a note --><?xml-stylesheet x?></svg>")).toBe(
      "<svg><rect/></svg>",
    );
  });

  it("escapes text so nothing in it becomes a tag", () => {
    expect(sanitizeSvg("<svg><text>1 &lt; 2 &lt;img src=x onerror=alert(1)&gt;</text></svg>")).toBe(
      "<svg><text>1 &lt; 2 &lt;img src=x onerror=alert(1)&gt;</text></svg>",
    );
  });
});
