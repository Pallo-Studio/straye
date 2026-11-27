import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { componentCode } from "./component-code";
import {
  addComponentProperty,
  combineAsVariants,
  createComponent,
  createInstance,
  setInstanceProperty,
  setSlot,
} from "./component-ops";
import { CanvasDoc } from "./doc";
import { setInteractions } from "./prototype";
import { setSemantics } from "./semantics-ops";
import { withFrameMetadata } from "./seo-code";

// Copied React that uses components has a props type per component (component-code.ts), so a strict TypeScript
// project takes it as pasted. This compiles real output with the project's own TypeScript and React types.

const ROOT = resolve(__dirname, "../../..");

/** A page using a variant set (with text and boolean properties, a link root), a card with a slot, and a link. */
function page() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  const pageId = doc.ensurePage();
  const home = doc.createArtboard(pageId, { name: "Home", styles: { width: 1440, height: 900 } });
  const about = doc.createArtboard(pageId, { name: "About" });
  const variants = doc.insertSpecs(
    ["Size=Small, Tone=Dark", "Size=Large, Tone=Dark", "Size=Small, Tone=Light"].map((name, i) => ({
      type: "frame" as const,
      name,
      styles: { left: i * 200, top: 3000, display: "flex", padding: 8 + i * 4, backgroundColor: "#111111" },
      children: [
        { type: "text" as const, name: "Label", text: "Start" },
        { type: "frame" as const, name: "Icon", styles: { width: 12, height: 12 } },
      ],
    })),
    { parentId: null, pageId },
  ) as string[];
  for (const id of variants) createComponent(doc, [id]);
  combineAsVariants(doc, variants, { name: "Button" });
  for (const main of variants) {
    const [label, icon] = doc.rawChildIds(main) as [string, string];
    addComponentProperty(doc, main, { name: "Label", type: "text", targets: [label] });
    addComponentProperty(doc, main, { name: "Show icon", type: "boolean", targets: [icon] });
  }
  setSemantics(doc, variants, { tag: "a" });

  const [card] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Card",
        styles: { left: 0, top: 4000, display: "flex", flexDirection: "column", padding: 12 },
        children: [
          { type: "text", name: "Title", text: "Card" },
          { type: "frame", name: "Body", children: [{ type: "text", name: "Placeholder", text: "Empty" }] },
          { type: "frame", name: "Children", children: [{ type: "text", text: "Default" }] },
        ],
      },
    ],
    { parentId: null, pageId },
  ) as [string];
  createComponent(doc, [card]);
  const [title, body, children] = doc.rawChildIds(card) as [string, string, string];
  setSlot(doc, [body], { name: "Content" });
  setSlot(doc, [children], {});
  // A button inside the card, whose label the page changes through the card.
  const nested = createInstance(doc, variants[1] as string, { parentId: card });

  // And a plain button whose root stays a button, swapped in for the card's action.
  const [plain] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Ghost button",
        styles: { left: 0, top: 5000 },
        children: [{ type: "text", text: "Ghost" }],
      },
    ],
    { parentId: null, pageId },
  ) as [string];
  createComponent(doc, [plain]);
  setSemantics(doc, [plain], { tag: "button" });
  const swapped = createInstance(doc, plain, { parentId: card });
  addComponentProperty(doc, card, { name: "Secondary", type: "instance", targets: [swapped] });

  const used = createInstance(doc, card, { parentId: home });
  setInstanceProperty(doc, used, "Secondary", variants[2] as string);
  doc.insertSpecs([{ type: "text", text: "Filled" }], { parentId: `${used};${body}` });
  doc.insertSpecs([{ type: "text", text: "Inside" }], { parentId: `${used};${children}` });
  doc.setText(`${used};${nested};${doc.rawChildIds(variants[1] as string)[0]}`, "Inner");
  doc.updateStyles(`${used};${title}`, { color: "#FF5500", position: "relative" });
  doc.setHidden([`${used};${title}`], false);

  const link = createInstance(doc, variants[1] as string, { parentId: home });
  setInstanceProperty(doc, link, "Label", "Read more");
  setInstanceProperty(doc, link, "Show icon", false);
  setInteractions(doc, link, [
    {
      trigger: { type: "click" },
      actions: [
        { type: "navigate", destinationId: about, transition: { type: "instant", duration: 0, easing: "easeOut" } },
      ],
    },
  ]);
  const light = createInstance(doc, variants[2] as string, { parentId: home });
  setInteractions(doc, light, [{ trigger: { type: "click" }, actions: [{ type: "back" }] }]);
  return { doc, home };
}

/** Compiles modules with the project's TypeScript, strict, unused locals refused; returns its output. */
function compile(files: Record<string, string>): { ok: boolean; output: string } {
  const dir = join(ROOT, "node_modules", ".cache", `straye-types-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    // The frameworks' own packages aren't installed here: their two names, typed as they are.
    writeFileSync(
      join(dir, "frameworks.d.ts"),
      [
        'declare module "next" {',
        "  export type Metadata = { title?: string; description?: string; [key: string]: unknown };",
        "  export type Viewport = { themeColor?: string; [key: string]: unknown };",
        "}",
        'declare module "@tanstack/react-router" {',
        "  export function createFileRoute(path: string): (options: { head?: () => unknown; component: () => unknown }) => unknown;",
        "}",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noUnusedLocals: true,
          noEmit: true,
          jsx: "react-jsx",
          target: "es2022",
          module: "esnext",
          moduleResolution: "bundler",
          lib: ["es2022", "dom"],
          types: [],
          skipLibCheck: true,
        },
        include: ["*.tsx", "*.d.ts"],
      }),
    );
    try {
      const output = execFileSync(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", dir], {
        encoding: "utf8",
      });
      return { ok: true, output };
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string };
      return { ok: false, output: `${failure.stdout ?? ""}${failure.stderr ?? ""}` };
    }
  } finally {
    if (!process.env.KEEP_TYPES) rmSync(dir, { recursive: true, force: true });
  }
}

describe("typed props in copied components", () => {
  it("types each component's props: strings, booleans, a set's values, nodes, a link's href and its click", () => {
    const { doc, home } = page();
    const code = componentCode(doc, [home], "inline") as string;
    expect(code).toMatch(/^import type \{ CSSProperties, ReactNode \} from "react";/);
    expect(code).toMatch(/type ButtonLargeDarkProps = \{\n {2}label\?: string;\n {2}showIcon\?: boolean;/);
    expect(code).toContain('size?: "Small" | "Large";');
    expect(code).toContain('tone?: "Dark" | "Light";');
    expect(code).toMatch(/type CardProps = \{[^}]*content\?: ReactNode;[^}]*children\?: ReactNode;/);
    expect(code).toContain('titleColor?: CSSProperties["color"];');
    expect(code).toContain("href?: string;");
    expect(code).toContain("onClick?: () => void;");
    expect(code).toMatch(/function Card\(\{[^}]*\}: CardProps\)/);
    expect(code).toContain("secondary?: ReactNode;");
    expect(code).toMatch(/type GhostButtonProps = \{\n {2}onClick\?: \(\) => void;/);
  }, 30_000);

  it("compiles page modules with components under strict and noUnusedLocals", () => {
    const { doc, home } = page();
    const files: Record<string, string> = {};
    for (const format of ["inline", "tailwind"] as const) {
      const code = componentCode(doc, [home], format) as string;
      files[`next-${format}.tsx`] = withFrameMetadata(doc, home, code, "next");
      files[`tanstack-${format}.tsx`] = withFrameMetadata(doc, home, code, "tanstack");
    }
    // The check itself refuses what copied code used to be: a component with untyped props.
    files["untyped.tsx"] = "export default function Old({ label }) {\n  return <div>{label}</div>;\n}\n";
    const refused = compile(files);
    expect(refused.ok).toBe(false);
    expect(refused.output).toMatch(/untyped\.tsx\(1,\d+\): error TS7031/);
    delete files["untyped.tsx"];
    const result = compile(files);
    expect(result.output).toBe("");
    expect(result.ok).toBe(true);
  }, 60_000);
});
