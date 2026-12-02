import { describe, expect, it } from "vitest";
import { blendColor, fromOklab, gradientPaint, parseBoxShadows, toOklab } from "./css-paint";
import { inUnicodeRange, parseFontFaces } from "./fonts";
import { helveticaWidth, pathOps, scenesToPdf } from "./pdf";
import { clampRadii, matrixDepth, parseRgba, rectPath, type Scene } from "./scene";
import { sceneToSvg } from "./svg";

const black = { r: 0, g: 0, b: 0, a: 1 };

const scene: Scene = {
  width: 200,
  height: 100,
  name: "Card",
  items: [
    {
      kind: "group",
      name: "Card",
      children: [
        {
          kind: "shape",
          shape: {
            kind: "rect",
            x: 0,
            y: 0,
            width: 200,
            height: 100,
            radii: [
              [12, 12],
              [12, 12],
              [12, 12],
              [12, 12],
            ],
          },
          fill: { kind: "color", color: { r: 255, g: 255, b: 255, a: 1 } },
        },
        {
          kind: "shape",
          shape: { kind: "rect", x: 10, y: 10, width: 50, height: 50 },
          fill: {
            kind: "linear",
            x1: 10,
            y1: 10,
            x2: 60,
            y2: 10,
            stops: [
              { offset: 0, color: { r: 255, g: 0, b: 0, a: 1 } },
              { offset: 1, color: { r: 0, g: 0, b: 255, a: 0.5 } },
            ],
          },
        },
        {
          kind: "group",
          transform: [0, 1, -1, 0, 100, 0],
          opacity: 0.5,
          clip: { kind: "rect", x: 0, y: 0, width: 20, height: 20 },
          children: [
            {
              kind: "shape",
              shape: { kind: "path", d: "M0 0 L20 20" },
              stroke: { paint: { kind: "color", color: black }, width: 2 },
            },
          ],
        },
        {
          kind: "text",
          font: { family: "Inter, sans-serif", face: "Inter", weight: 700, style: "normal", size: 16 },
          fill: { kind: "color", color: black },
          letterSpacing: -0.32,
          words: [
            { text: "Hello", x: 70, y: 30, width: 40 },
            { text: "(world)", x: 114, y: 30, width: 50 },
          ],
          decorations: [],
        },
      ],
    },
  ],
};

describe("SVG output", () => {
  const svg = sceneToSvg(scene, { fontCss: '@font-face{font-family:"Inter"}' });

  it("is a sized SVG with fonts and gradients in its defs", () => {
    expect(svg).toMatch(
      /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"[^>]* width="200" height="100" viewBox="0 0 200 100"/,
    );
    expect(svg).toContain('<style>@font-face{font-family:"Inter"}</style>');
    expect(svg).toContain('<linearGradient id="g1" gradientUnits="userSpaceOnUse" x1="10" y1="10" x2="60" y2="10">');
    expect(svg).toContain('<stop offset="1" stop-color="#0000FF" stop-opacity="0.5"/>');
  });

  it("draws boxes as rects and keeps transforms, opacity and clips on groups", () => {
    expect(svg).toContain('<rect x="0" y="0" width="200" height="100" rx="12" ry="12" fill="#FFFFFF"/>');
    expect(svg).toContain('<rect x="10" y="10" width="50" height="50" fill="url(#g1)"/>');
    expect(svg).toMatch(/<g transform="matrix\(0 1 -1 0 100 0\)" opacity="0.5" clip-path="url\(#c\d+\)">/);
    expect(svg).toContain('<path d="M0 0 L20 20" fill="none" stroke="#000000" stroke-width="2"/>');
  });

  it("writes text as real text, word by word, escaped", () => {
    expect(svg).toContain(
      '<text xml:space="preserve" font-family="Inter, sans-serif" font-size="16" font-weight="700" letter-spacing="-0.32" fill="#000000"><tspan x="70" y="30">Hello</tspan><tspan x="114" y="30">(world)</tspan></text>',
    );
  });

  it("keeps a pill a pill: oversized radii scale together, as in CSS, instead of clamping apart", () => {
    const pill = sceneToSvg({
      width: 120,
      height: 40,
      name: "Pill",
      items: [
        {
          kind: "shape",
          shape: {
            kind: "rect",
            x: 0,
            y: 0,
            width: 120,
            height: 40,
            radii: [
              [999, 999],
              [999, 999],
              [999, 999],
              [999, 999],
            ],
          },
          fill: { kind: "color", color: { r: 0, g: 0, b: 0, a: 1 } },
        },
      ],
    });
    expect(pill).toContain('rx="20" ry="20"');
  });

  it("keeps an SVG node's markup, placed in its box", () => {
    const out = sceneToSvg({
      width: 10,
      height: 10,
      name: "Icon",
      items: [
        { kind: "svg", markup: '<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>', x: 1, y: 2, width: 8, height: 8 },
      ],
    });
    expect(out).toContain('<svg viewBox="0 0 24 24" x="1" y="2" width="8" height="8"><path d="M0 0"/></svg>');
  });
});

const latin1 = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");

describe("PDF output", () => {
  it("writes a valid file: header, one page per scene, and a cross-reference table that points at each object", async () => {
    const bytes = await scenesToPdf([scene, { ...scene, name: "Second" }], { images: new Map() });
    const text = latin1(bytes);
    expect(text.startsWith("%PDF-1.7\n")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(text).toContain("/Type /Pages /Kids [");
    expect(text).toContain("/Count 2");
    expect(text.match(/\/Type \/Page\b/g)).toHaveLength(2);
    // Every xref offset lands on "N 0 obj".
    const startxref = Number(/startxref\n(\d+)/.exec(text)?.[1]);
    const table = text.slice(startxref).split("\n");
    const count = Number(table[1]?.split(" ")[1]);
    for (let i = 1; i < count; i++) {
      const offset = Number(table[2 + i]?.slice(0, 10));
      expect(text.slice(offset, offset + `${i} 0 obj`.length)).toBe(`${i} 0 obj`);
    }
  });

  it("flips to CSS coordinates, uses shadings for gradients, and adds a text layer", async () => {
    const text = latin1(await scenesToPdf([scene], { images: new Map() }));
    expect(text).toContain("/MediaBox [0 0 200 100]");
    expect(text).toContain("1 0 0 -1 0 100 cm");
    expect(text).toContain("/ShadingType 2");
    expect(text).toContain("/Sh1 sh");
    // No outlines were given, so the words are visible Helvetica, positioned and flipped upright.
    expect(text).toContain("1 0 0 -1 70 30 Tm");
    expect(text).toContain("(Hello) Tj");
    expect(text).toContain("(\\(world\\)) Tj");
    expect(text).toContain("/BaseFont /Helvetica");
  });

  it("draws outlines and makes the text layer invisible when the font could be read", async () => {
    const text = latin1(
      await scenesToPdf([scene], {
        images: new Map(),
        outline: (_item, word) => `M${word.x} ${word.y}L${word.x + 5} ${word.y}Z`,
      }),
    );
    expect(text).toContain("70 30 m\n75 30 l\nh");
    expect(text).toContain("3 Tr");
  });

  it("turns path data into path operators", () => {
    expect(pathOps("M0 0 C1 2 3 4 5 6 L7 8 Z")).toBe("0 0 m\n1 2 3 4 5 6 c\n7 8 l\nh");
  });

  it("draws an elliptical radial gradient as a circle squashed about its centre", async () => {
    const stops = [
      { offset: 0, color: { r: 0, g: 0, b: 0, a: 1 } },
      { offset: 1, color: { r: 255, g: 255, b: 255, a: 1 } },
    ];
    const text = latin1(
      await scenesToPdf(
        [
          {
            width: 200,
            height: 100,
            name: "Ellipse",
            items: [
              {
                kind: "shape",
                shape: { kind: "rect", x: 0, y: 0, width: 200, height: 100 },
                fill: { kind: "radial", cx: 100, cy: 50, rx: 100, ry: 50, stops },
              },
            ],
          },
        ],
        { images: new Map() },
      ),
    );
    expect(text).toContain("/Coords [100 50 0 100 50 100]");
    // y' = 0.5 y + 25: the circle of radius 100 about (100, 50) becomes the 100 by 50 ellipse.
    expect(text).toContain("W n\n1 0 0 0.5 0 25 cm\n/Sh1 sh");
  });

  it("sizes the text layer with Helvetica's widths", () => {
    expect(helveticaWidth("Hi", 10)).toBeCloseTo((722 + 222) / 100);
  });
});

describe("reading computed CSS", () => {
  const box = { x: 0, y: 0, width: 200, height: 100 };

  it("follows the CSS gradient line for linear gradients", () => {
    const right = gradientPaint("linear-gradient(90deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)", box);
    expect(right).toMatchObject({ kind: "linear", x1: 0, y1: 50, x2: 200, y2: 50 });
    const down = gradientPaint("linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))", box);
    expect(down).toMatchObject({ x1: 100, y1: 0, x2: 100, y2: 100 });
    // A corner: the line is perpendicular to the other diagonal, so the far corner is exactly at 100%.
    const corner = gradientPaint("linear-gradient(to right bottom, rgb(0, 0, 0), rgb(255, 255, 255))", box);
    if (corner?.kind !== "linear") throw new Error("not linear");
    const dx = corner.x2 - corner.x1;
    const dy = corner.y2 - corner.y1;
    // The corner (200, 100) projects onto the end of the gradient line.
    const t = ((200 - corner.x1) * dx + (100 - corner.y1) * dy) / (dx * dx + dy * dy);
    expect(t).toBeCloseTo(1);
  });

  it("spreads stops without positions evenly and reads pixel positions", () => {
    const paint = gradientPaint(
      "linear-gradient(90deg, rgb(0, 0, 0), rgb(1, 1, 1), rgb(2, 2, 2) 150px, rgb(3, 3, 3))",
      box,
    );
    expect(paint?.kind === "linear" && paint.stops.map((stop) => stop.offset)).toEqual([0, 0.375, 0.75, 1]);
  });

  it("sizes radial gradients like CSS", () => {
    expect(gradientPaint("radial-gradient(circle, rgb(0, 0, 0), rgb(9, 9, 9))", box)).toMatchObject({
      kind: "radial",
      cx: 100,
      cy: 50,
      rx: Math.hypot(100, 50),
    });
    const ellipse = gradientPaint("radial-gradient(at 0% 0%, rgb(0, 0, 0), rgb(9, 9, 9))", box);
    expect(ellipse).toMatchObject({ cx: 0, cy: 0 });
    if (ellipse?.kind !== "radial") throw new Error("not radial");
    expect(ellipse.rx).toBeCloseTo(200 * Math.SQRT2);
    expect(ellipse.ry).toBeCloseTo(100 * Math.SQRT2);
    expect(gradientPaint("radial-gradient(40px, rgb(0, 0, 0), rgb(9, 9, 9))", box)).toMatchObject({ rx: 40, ry: 40 });
  });

  it("blends stops in OKLab or OKLCH when the gradient says so", () => {
    const paint = gradientPaint("linear-gradient(90deg in oklab, rgb(255, 0, 0), rgb(0, 0, 255))", box);
    if (paint?.kind !== "linear") throw new Error("not linear");
    expect(paint.x2).toBe(200);
    expect(paint.stops).toHaveLength(9);
    expect(paint.stops[0]?.color).toMatchObject({ r: 255, g: 0, b: 0 });
    expect(paint.stops[8]?.color).toMatchObject({ r: 0, g: 0, b: 255 });
    // OKLab's middle of red and blue is lighter and pinker than sRGB's (127, 0, 127).
    const middle = paint.stops[4]?.color;
    expect(middle?.r).toBeGreaterThan(127);
    expect(middle?.g).toBeGreaterThan(0);
    expect(fromOklab(toOklab({ r: 12, g: 200, b: 99, a: 1 }), 1)).toEqual({ r: 12, g: 200, b: 99, a: 1 });
    // OKLCH keeps the chroma up: its middle of red and blue is more saturated than OKLab's.
    const lch = blendColor({ r: 255, g: 0, b: 0, a: 1 }, { r: 0, g: 0, b: 255, a: 1 }, 0.5, "oklch");
    expect(Math.max(lch.r, lch.g, lch.b) - Math.min(lch.r, lch.g, lch.b)).toBeGreaterThan(
      Math.max(middle?.r ?? 0, middle?.g ?? 0, middle?.b ?? 0) -
        Math.min(middle?.r ?? 0, middle?.g ?? 0, middle?.b ?? 0),
    );
  });

  it("reads box shadows in computed order", () => {
    expect(parseBoxShadows("rgba(0, 0, 0, 0.25) 0px 4px 12px 0px, rgb(255, 0, 0) 1px 2px 3px 4px inset")).toEqual([
      { inset: false, x: 0, y: 4, blur: 12, spread: 0, color: { r: 0, g: 0, b: 0, a: 0.25 } },
      { inset: true, x: 1, y: 2, blur: 3, spread: 4, color: { r: 255, g: 0, b: 0, a: 1 } },
    ]);
  });

  it("parses colours and clamps radii that don't fit", () => {
    expect(parseRgba("rgb(1 2 3 / 50%)")).toEqual({ r: 1, g: 2, b: 3, a: 0.5 });
    expect(parseRgba("color(srgb 1 0 0.5)")).toEqual({ r: 255, g: 0, b: 128, a: 1 });
    expect(
      clampRadii(100, 40, [
        [30, 30],
        [30, 30],
        [30, 30],
        [30, 30],
      ])?.[0],
    ).toEqual([20, 20]);
    expect(rectPath(0, 0, 10, 10)).toBe("M0 0H10V10H0Z");
  });
});

describe("font faces", () => {
  const css = `/* latin */
@font-face {
  font-family: 'Inter';
  font-style: normal;
  font-weight: 700;
  src: url(https://fonts.gstatic.com/s/inter/v1/latin.woff2) format('woff2');
  unicode-range: U+0000-00FF, U+0131;
}
/* cyrillic */
@font-face {
  font-family: 'Inter';
  font-style: normal;
  font-weight: 700;
  src: url(https://fonts.gstatic.com/s/inter/v1/cyrillic.woff2) format('woff2');
  unicode-range: U+0400-045F;
}`;

  it("reads Google's @font-face blocks and matches characters to their subset", () => {
    const faces = parseFontFaces(css);
    expect(faces.map((face) => [face.url.split("/").pop(), face.weight])).toEqual([
      ["latin.woff2", 700],
      ["cyrillic.woff2", 700],
    ]);
    expect(inUnicodeRange(faces[0]?.unicodeRange ?? null, "A".charCodeAt(0))).toBe(true);
    expect(inUnicodeRange(faces[0]?.unicodeRange ?? null, "Ж".charCodeAt(0))).toBe(false);
    expect(inUnicodeRange(faces[1]?.unicodeRange ?? null, "Ж".charCodeAt(0))).toBe(true);
    expect(inUnicodeRange("U+4??", 0x4af)).toBe(true);
  });
});

describe("3D in vector exports", () => {
  // Computed values as Chromium serializes them.
  const rotateY60 = "matrix3d(0.5, 0, -0.866025, 0, 0, 1, 0, 0, 0.866025, 0, 0.5, 0, 0, 0, 0, 1)";
  const rotateY180 = "matrix3d(-1, 0, -1.22465e-16, 0, 0, 1, 0, 0, 1.22465e-16, 0, -1, 0, 0, 0, 0, 1)";
  const ownPerspective = "matrix3d(0.5, 0, -0.866025, 0.00108253, 0, 1, 0, 0, 0.866025, 0, 0.5, -0.000625, 0, 0, 0, 1)";

  it("treats 2D matrices, and a matrix3d that only says one, as flat", () => {
    expect(matrixDepth("none")).toBeNull();
    expect(matrixDepth("matrix(0.866, 0.5, -0.5, 0.866, 0, 0)")).toBeNull();
    expect(matrixDepth("matrix(1, 0, 0, -1, 0, 0)")).toBeNull();
    expect(matrixDepth("matrix3d(0.866, 0.5, 0, 0, -0.5, 0.866, 0, 0, 0, 0, 1, 0, 10, 20, 0, 1)")).toBeNull();
  });

  it("finds tilts and depths, which leave the plane but flatten to an exact 2D matrix", () => {
    expect(matrixDepth(rotateY60)).toEqual({ depth: true, projective: false, back: false });
    expect(matrixDepth("matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 40, 1)")).toEqual({
      depth: true,
      projective: false,
      back: false,
    });
  });

  it("finds a perspective of the layer's own, which no vector format can draw", () => {
    expect(matrixDepth(ownPerspective)?.projective).toBe(true);
  });

  it("knows a layer turned to show its back face", () => {
    expect(matrixDepth(rotateY180)?.back).toBe(true);
    expect(matrixDepth(rotateY60)?.back).toBe(false);
  });

  it("draws a 3D subtree as an embedded picture, while a flat turn stays vector", () => {
    const picture = "data:image/png;base64,iVBORw0KGgo=";
    const svg = sceneToSvg({
      width: 300,
      height: 200,
      name: "Cube",
      items: [
        {
          kind: "group",
          name: "Scene",
          children: [{ kind: "raster", href: picture, x: -20, y: -10, width: 240, height: 220 }],
        },
        {
          kind: "group",
          name: "Turned",
          transform: [0.866, 0.5, -0.5, 0.866, 0, 0],
          children: [
            {
              kind: "shape",
              shape: { kind: "rect", x: 0, y: 0, width: 40, height: 40 },
              fill: { kind: "color", color: black },
            },
          ],
        },
      ],
    });
    expect(svg).toContain(`<image href="${picture}" x="-20" y="-10" width="240" height="220"`);
    expect(svg).toMatch(/<g[^>]*transform="matrix\(0\.866 0\.5 -0\.5 0\.866 0 0\)"/);
    expect(svg).toContain("<rect");
  });
});
