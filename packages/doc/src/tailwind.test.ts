import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { CanvasDoc } from "./doc";
import { stylesToTailwind, toTailwindJsx } from "./tailwind";

const tw = (styles: Record<string, string>) => stylesToTailwind(styles);

describe("styles to Tailwind classes", () => {
  it("maps flex layout", () => {
    expect(
      tw({
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        alignItems: "center",
        gap: "16px",
        flexWrap: "wrap",
      }),
    ).toEqual({ classes: ["flex", "flex-col", "flex-wrap", "justify-between", "items-center", "gap-4"], rest: {} });
    expect(tw({ flexDirection: "row", flexGrow: "1", flexShrink: "0", alignSelf: "stretch" }).classes).toEqual([
      "self-stretch",
      "grow",
      "shrink-0",
    ]);
  });

  it("uses the spacing scale for even pixels and brackets for odd ones", () => {
    expect(tw({ padding: "32px 48px" }).classes).toEqual(["py-8", "px-12"]);
    expect(tw({ padding: "10px" }).classes).toEqual(["p-2.5"]);
    expect(tw({ padding: "8px 12px 16px 12px" }).classes).toEqual(["pt-2", "pb-4", "px-3"]);
    expect(tw({ paddingTop: "4px", paddingLeft: "7px" }).classes).toEqual(["pt-1", "pl-[7px]"]);
    expect(tw({ gap: "1px" }).classes).toEqual(["gap-px"]);
    expect(tw({ position: "absolute", left: "-16px", top: "137px" }).classes).toEqual([
      "absolute",
      "top-[137px]",
      "-left-4",
    ]);
  });

  it("maps sizes to keywords or arbitrary values", () => {
    expect(tw({ width: "100%", height: "fit-content" }).classes).toEqual(["w-full", "h-fit"]);
    expect(tw({ width: "1440px", minHeight: "1px" }).classes).toEqual(["w-[1440px]", "min-h-px"]);
  });

  it("maps type, keeping a literal font family inline", () => {
    expect(
      tw({
        fontFamily: "Inter",
        fontSize: "48px",
        fontWeight: "700",
        lineHeight: "56px",
        letterSpacing: "-0.02em",
        textAlign: "center",
        textTransform: "uppercase",
        color: "#0E121B",
      }),
    ).toEqual({
      classes: [
        "text-[48px]",
        "font-bold",
        "leading-[56px]",
        "tracking-[-0.02em]",
        "text-center",
        "uppercase",
        "text-[#0E121B]",
      ],
      rest: { fontFamily: "Inter" },
    });
  });

  it("turns tokens in Tailwind's namespaces into theme classes", () => {
    expect(
      tw({
        backgroundColor: "var(--color-accent)",
        color: "var(--color-text-2)",
        gap: "var(--spacing-4)",
        borderRadius: "var(--radius-lg)",
        fontFamily: "var(--font-display)",
        fontSize: "var(--text-xl)",
        fontWeight: "var(--font-weight-semibold)",
        letterSpacing: "var(--tracking-tight)",
        lineHeight: "var(--leading-snug)",
      }).classes,
    ).toEqual([
      "gap-4",
      "font-display",
      "text-xl",
      "font-semibold",
      "leading-snug",
      "tracking-tight",
      "text-text-2",
      "bg-accent",
      "rounded-lg",
    ]);
    // A token outside the namespace is used as a variable.
    expect(tw({ backgroundColor: "var(--brand)", fontSize: "var(--size-body)" }).classes).toEqual([
      "text-(length:--size-body)",
      "bg-(--brand)",
    ]);
  });

  it("maps paint, borders and effects", () => {
    expect(
      tw({
        backgroundColor: "white",
        opacity: "0.5",
        mixBlendMode: "multiply",
        borderRadius: "12px",
        borderWidth: "1px",
        borderStyle: "dashed",
        borderColor: "rgb(0 0 0 / 0.1)",
        boxShadow: "0px 4px 12px rgba(0, 0, 0, 0.1)",
        filter: "blur(4px) grayscale(100%)",
        transform: "rotate(-12deg)",
      }).classes,
    ).toEqual([
      "bg-white",
      "opacity-50",
      "mix-blend-multiply",
      "rounded-[12px]",
      "border",
      "border-dashed",
      "border-[rgb(0_0_0_/_0.1)]",
      "shadow-[0px_4px_12px_rgba(0,_0,_0,_0.1)]",
      "blur-[4px]",
      "grayscale",
      "-rotate-12",
    ]);
    expect(tw({ borderRadius: "9999px" }).classes).toEqual(["rounded-full"]);
    expect(tw({ backgroundImage: "linear-gradient(90deg, #fff 0%, #000 100%)" }).classes).toEqual([
      "bg-[linear-gradient(90deg,_#fff_0%,_#000_100%)]",
    ]);
  });

  it("collapses line clamping into line-clamp", () => {
    expect(
      tw({ display: "-webkit-box", WebkitLineClamp: "2", WebkitBoxOrient: "vertical", overflow: "hidden" }),
    ).toEqual({ classes: ["line-clamp-2"], rest: {} });
  });

  it("keeps what has no class inline", () => {
    expect(tw({ WebkitTextStroke: "1px red", filter: "url(#x)" })).toEqual({
      classes: [],
      rest: { WebkitTextStroke: "1px red", filter: "url(#x)" },
    });
  });
});

describe("JSX with Tailwind", () => {
  it("writes className with inline fallbacks, and SVGs with their own attributes", () => {
    const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
    const pageId = doc.ensurePage();
    const board = doc.createArtboard(pageId, { name: "Card", styles: { width: 320, height: 200, padding: 24 } });
    doc.createNode(
      {
        type: "text",
        text: "Hello {world}",
        styles: { fontFamily: "Inter", fontSize: 24, fontWeight: 600, color: "#111111" },
      },
      { parentId: board },
    );
    doc.createNode(
      {
        type: "svg",
        svg: '<svg viewBox="0 0 10 10" stroke-width="2"><path d="M0 0L10 10"/></svg>',
        styles: { width: 20, height: 20 },
      },
      { parentId: board },
    );
    expect(toTailwindJsx(doc, [board])).toBe(
      [
        '<div className="flex flex-col p-6 w-[320px] h-[200px] bg-[#FFFFFF]">',
        '  <div className="text-[24px] font-semibold whitespace-pre-wrap text-[#111111]" style={{ fontFamily: "Inter" }}>{"Hello {world}"}</div>',
        '  <svg viewBox="0 0 10 10" strokeWidth="2" className="w-[20px] h-[20px]">',
        '    <path d="M0 0L10 10" />',
        "  </svg>",
        "</div>",
      ].join("\n"),
    );
  });
});
