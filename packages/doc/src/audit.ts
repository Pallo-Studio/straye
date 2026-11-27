import { breakpointFrames, PHONE_MAX_WIDTH } from "./breakpoints";
import { composite, contrastNeeds, contrastRatio, hexOf, isLargeText, parseCssColor, type RGBA } from "./contrast";
import { px } from "./css";
import type { CanvasDoc } from "./doc";
import { resolveTokenRefs } from "./render";
import type { TextRun } from "./rich-text";
import { isHeading, SemanticCode } from "./semantics";
import { JSON_LD_SAMPLES, resolveSeo, SEO_LIMITS } from "./seo";
import type { NodeData, ThemeMode } from "./types";

// The SEO and accessibility audit of one page (a top-level frame): its headings, images, links and buttons as the
// code will write them (semantics.ts), its page SEO (seo.ts), the contrast of its text in both themes, and its tap
// targets when it is a phone layout. Each finding names the layer to select. Pure, so the editor's panel, the MCP
// audit_page tool and the tests all run the same rules.

export const AUDIT_RULES = [
  "h1-missing",
  "h1-multiple",
  "heading-skip",
  "img-alt",
  "link-empty",
  "button-empty",
  "link-text",
  "link-href",
  "title-missing",
  "title-length",
  "description-missing",
  "description-length",
  "social-image",
  "json-ld-sample",
  "contrast",
  "tap-target",
  "lang-missing",
] as const;
export type AuditRule = (typeof AUDIT_RULES)[number];
export type AuditSeverity = "error" | "warning" | "info";

export type AuditFinding = {
  rule: AuditRule;
  severity: AuditSeverity;
  /** What is wrong, in a short line. */
  message: string;
  /** What to do about it. */
  hint: string;
  /** The layer to select (the page frame for page-wide findings). */
  nodeId: string;
  nodeName: string;
  /** Contrast findings: the theme, the ratio and what it needs. */
  mode?: ThemeMode;
  ratio?: number;
  needs?: number;
};

export type AuditResult = {
  frameId: string;
  findings: AuditFinding[];
  /** The checks that ran and found nothing. */
  passed: AuditRule[];
  /** The checks that didn't apply (no phone layout for tap targets). */
  skipped: AuditRule[];
};

export type AuditOptions = {
  /** A layer's laid out size, when the caller can measure it (the editor reads the DOM). */
  measure?: (id: string) => { width: number; height: number } | null;
  /**
   * Frames to check tap targets in. Defaults to the design's breakpoints that reach phone widths (480 px or less), or
   * the page itself when it has none and is phone sized.
   */
  phoneFrameIds?: string[];
};

const GENERIC_LINK_TEXT =
  /^(click here|click|here|read more|more|learn more|link|this link|go|details|more info|continue|view|see more)$/i;

const SEVERITY_ORDER: Record<AuditSeverity, number> = { error: 0, warning: 1, info: 2 };

/** Metadata checks need only the page frame, so editing its head never traverses the canvas. */
export function auditPageSeo(frame: NodeData): AuditFinding[] {
  const frameId = frame.id;
  const findings: AuditFinding[] = [];
  const add = (finding: Omit<AuditFinding, "nodeName">) => findings.push({ ...finding, nodeName: frame.name });
  const seo = frame.seo ?? {};
  const resolved = resolveSeo(frame);
  if (!seo.title)
    add({
      rule: "title-missing",
      severity: "error",
      message: "No page title",
      hint: `Search results would show the frame's name, "${frame.name}". Set a title in Page SEO.`,
      nodeId: frameId,
    });
  else if (seo.title.length < SEO_LIMITS.title.min || seo.title.length > SEO_LIMITS.title.max)
    add({
      rule: "title-length",
      severity: "warning",
      message: `Title is ${seo.title.length} characters`,
      hint: `Aim for ${SEO_LIMITS.title.min} to ${SEO_LIMITS.title.max}: Google cuts longer titles.`,
      nodeId: frameId,
    });
  if (!seo.description)
    add({
      rule: "description-missing",
      severity: "warning",
      message: "No meta description",
      hint: "Search engines will pick a snippet themselves. Write one in Page SEO.",
      nodeId: frameId,
    });
  else if (seo.description.length < SEO_LIMITS.description.min || seo.description.length > SEO_LIMITS.description.max)
    add({
      rule: "description-length",
      severity: "warning",
      message: `Description is ${seo.description.length} characters`,
      hint: `Aim for ${SEO_LIMITS.description.min} to ${SEO_LIMITS.description.max}: Google cuts it near 160.`,
      nodeId: frameId,
    });
  if (!resolved.image)
    add({
      rule: "social-image",
      severity: "warning",
      message: "No social image",
      hint: "Shared links show a bare card. Render a frame at 1200 by 630 in Page SEO.",
      nodeId: frameId,
    });
  const samples = JSON_LD_SAMPLES.filter((sample) => (seo.jsonLd ?? []).some((block) => block.json.includes(sample)));
  if (samples.length)
    add({
      rule: "json-ld-sample",
      severity: "warning",
      message: "Structured data has sample values",
      hint: `Replace ${samples.map((sample) => `"${sample}"`).join(", ")} in Page SEO, Structured data: search engines read them as this page's.`,
      nodeId: frameId,
    });
  if (!seo.lang)
    add({
      rule: "lang-missing",
      severity: "warning",
      message: "No page language",
      hint: 'Set the language in Page SEO ("en"), so screen readers pronounce it right.',
      nodeId: frameId,
    });

  return findings;
}

export function auditPage(doc: CanvasDoc, frameId: string, options: AuditOptions = {}): AuditResult {
  const frame = doc.node(frameId);
  if (!frame || frame.parentId !== null || frame.type !== "frame")
    throw new Error("The audit runs on a page: a top-level frame.");
  const code = new SemanticCode(doc, "html");
  const findings: AuditFinding[] = [];
  const ran = new Set<AuditRule>();
  const skipped: AuditRule[] = [];
  const add = (finding: Omit<AuditFinding, "nodeName"> & { nodeName?: string }) =>
    findings.push({ ...finding, nodeName: finding.nodeName ?? doc.node(finding.nodeId)?.name ?? "" });

  // Layers in document order, without hidden subtrees (display: none hides them from everyone).
  const visible: NodeData[] = [];
  const walk = (id: string) => {
    const node = doc.node(id);
    if (!node || node.hidden) return;
    visible.push(node);
    for (const child of doc.childIds(id)) walk(child);
  };
  walk(frameId);

  // ---- Headings ----
  ran.add("h1-missing").add("h1-multiple").add("heading-skip");
  const headings = visible.filter((node) => isHeading(code.element(node.id).tag));
  const h1s = headings.filter((node) => code.element(node.id).tag === "h1");
  if (!h1s.length)
    add({
      rule: "h1-missing",
      severity: "error",
      message: "The page has no h1",
      hint: "Make the page's main title a Heading 1 in the HTML section.",
      nodeId: frameId,
    });
  for (const extra of h1s.slice(1))
    add({
      rule: "h1-multiple",
      severity: "warning",
      message: "More than one h1",
      hint: "Keep one h1 for the page's title; make this one h2.",
      nodeId: extra.id,
    });
  let previous: number | null = null;
  for (const heading of headings) {
    const level = Number(code.element(heading.id).tag.slice(1));
    if (previous !== null && level > previous + 1)
      add({
        rule: "heading-skip",
        severity: "warning",
        message: `Heading level skipped: h${previous} then h${level}`,
        hint: `Make it h${previous + 1}, or add the level between.`,
        nodeId: heading.id,
      });
    previous = level;
  }

  // ---- Images, links and buttons ----
  ran.add("img-alt").add("link-empty").add("button-empty").add("link-text").add("link-href");
  for (const node of visible) {
    const element = code.element(node.id);
    const sem = node.semantics ?? {};
    const isImage = element.tag === "img" || element.attrs.some(([name, value]) => name === "role" && value === "img");
    if (isImage && node.type !== "svg" && !sem.decorative && !sem.alt?.trim())
      add({
        rule: "img-alt",
        severity: "error",
        message: "Image has no alt text",
        hint: "Describe it in the HTML section, or mark it decorative.",
        nodeId: node.id,
      });
    if (element.tag !== "a" && element.tag !== "button") continue;
    const name = accessibleName(doc, code, node);
    const what = element.tag === "a" ? "Link" : "Button";
    if (!name)
      add({
        rule: element.tag === "a" ? "link-empty" : "button-empty",
        severity: "error",
        message: `${what} has no text`,
        hint: "Give it visible text, or a label (aria-label) in the HTML section.",
        nodeId: node.id,
      });
    else if (!sem.ariaLabel && GENERIC_LINK_TEXT.test(name.trim()))
      add({
        rule: "link-text",
        severity: "warning",
        message: `${what} text says "${name.trim()}"`,
        hint: "Say where it goes or what it does, or add a label.",
        nodeId: node.id,
      });
    if (element.tag === "a" && !sem.href)
      add({
        rule: "link-href",
        severity: "warning",
        message: "Link goes nowhere",
        hint: "Set its href in the HTML section, or make it a button.",
        nodeId: node.id,
      });
  }

  // ---- Inline links in text (rich-text.ts) ----
  for (const node of visible) {
    if (node.type !== "text" || !node.runs || !code.allowsInlineLinks(node.id)) continue;
    for (const link of inlineLinks(node.runs)) {
      const label = link.text.replace(/\s+/g, " ").trim();
      if (GENERIC_LINK_TEXT.test(label))
        add({
          rule: "link-text",
          severity: "warning",
          message: `Inline link text says "${label}"`,
          hint: 'Say where it goes, like "Read the pricing guide", so it makes sense on its own.',
          nodeId: node.id,
        });
      const href = link.run.link?.href;
      const target = link.run.link?.nodeId;
      if (!href && !(target && doc.has(target)))
        add({
          rule: "link-href",
          severity: "warning",
          message: `Inline link "${label}" goes nowhere`,
          hint: target ? "The frame it went to is gone. Pick another page for it." : "Give it a URL or a page.",
          nodeId: node.id,
        });
    }
  }

  // ---- Page SEO ----
  ran.add("title-missing").add("title-length").add("description-missing").add("description-length");
  ran.add("social-image").add("lang-missing").add("json-ld-sample");
  findings.push(...auditPageSeo(frame));

  // ---- Contrast, in both themes ----
  ran.add("contrast");
  for (const mode of ["light", "dark"] as const) {
    const tokens = doc.tokenDeclarations(mode);
    const resolve = (value: string | undefined) => (value ? resolveTokenRefs(value, tokens) : value);
    for (const node of visible) {
      if (node.type !== "text" || !(node.text ?? "").trim()) continue;
      // Formatted text is checked run by run (each with its own colour, size, weight and highlight); the worst
      // against what it needs is reported, naming its words.
      let worst: { measured: NonNullable<ReturnType<typeof textContrast>>; label: string | null } | null = null;
      for (const variant of contrastVariants(node)) {
        const measured = textContrast(doc, variant.node, resolve);
        if (!measured) continue;
        const score = measured.ratio / contrastNeeds(measured.large).aa;
        if (!worst || score < worst.measured.ratio / contrastNeeds(worst.measured.large).aa)
          worst = { measured, label: variant.label };
      }
      if (!worst) continue;
      const { ratio, large, text, background } = worst.measured;
      const needs = contrastNeeds(large);
      const rounded = Math.floor(ratio * 100) / 100;
      const pair = `${hexOf(text)} on ${hexOf(background)}${worst.label ? ` ("${worst.label}")` : ""}`;
      if (ratio < needs.aa)
        add({
          rule: "contrast",
          severity: "error",
          message: `Text contrast ${rounded.toFixed(2)}:1 in ${mode}`,
          hint: `AA needs ${needs.aa}:1${large ? " for large text" : ""}. ${pair}.`,
          nodeId: node.id,
          mode,
          ratio: rounded,
          needs: needs.aa,
        });
      else if (ratio < needs.aaa)
        add({
          rule: "contrast",
          severity: "info",
          message: `Passes AA, not AAA, in ${mode} (${rounded.toFixed(2)}:1)`,
          hint: `AAA needs ${needs.aaa}:1${large ? " for large text" : ""}. ${pair}.`,
          nodeId: node.id,
          mode,
          ratio: rounded,
          needs: needs.aaa,
        });
    }
  }

  // ---- Tap targets on phone layouts ----
  const phones = options.phoneFrameIds ?? phoneFrames(doc, frameId, options.measure);
  if (!phones.length) skipped.push("tap-target");
  else {
    ran.add("tap-target");
    for (const phone of phones) {
      for (const id of doc.subtreeIds(phone)) {
        const node = doc.node(id);
        if (!node || node.hidden) continue;
        // Links and buttons, and anything the prototype makes clickable (prototype-code.ts writes those as links or
        // click handlers).
        const tag = code.element(id).tag;
        const clickable = (node.interactions ?? []).some((interaction) => interaction.trigger.type === "click");
        if (tag !== "a" && tag !== "button" && !clickable) continue;
        const size = options.measure?.(id) ?? sizeFromStyles(node);
        if (!size) continue;
        const short = Math.min(size.width, size.height);
        if (short < 24)
          add({
            rule: "tap-target",
            severity: "warning",
            message: `Tap target ${Math.round(size.width)} by ${Math.round(size.height)}`,
            hint: "Make it at least 24 by 24 (WCAG AA), better 44 by 44, with padding.",
            nodeId: id,
          });
        else if (short < 44)
          add({
            rule: "tap-target",
            severity: "info",
            message: `Tap target ${Math.round(size.width)} by ${Math.round(size.height)}`,
            hint: "44 by 44 is easier to hit (WCAG AAA, Apple and Google guidelines).",
            nodeId: id,
          });
      }
    }
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  const failed = new Set(findings.filter((finding) => finding.severity !== "info").map((finding) => finding.rule));
  return { frameId, findings, passed: [...ran].filter((rule) => !failed.has(rule)), skipped };
}

/**
 * Where people tap: for a design with breakpoints (breakpoints.ts), every frame whose range reaches phone widths,
 * whichever of its frames is audited; for a single frame, the frame when it is phone sized.
 */
export function phoneFrames(doc: CanvasDoc, frameId: string, measure?: AuditOptions["measure"]): string[] {
  const frames = breakpointFrames(doc, frameId);
  if (frames.length > 1) return frames.filter((frame) => frame.minWidth <= PHONE_MAX_WIDTH).map((frame) => frame.id);
  const width = measure?.(frameId)?.width ?? px(doc.node(frameId)?.styles.width) ?? null;
  return width !== null && width <= PHONE_MAX_WIDTH ? [frameId] : [];
}

function sizeFromStyles(node: NodeData): { width: number; height: number } | null {
  const width = px(node.styles.width);
  const height = px(node.styles.height);
  return width !== null && height !== null ? { width, height } : null;
}

/** A text's inline links, neighbouring runs of one link joined, with their words. */
function inlineLinks(runs: TextRun[]): { run: TextRun; text: string }[] {
  const out: { run: TextRun; text: string }[] = [];
  for (const run of runs) {
    if (!run.link) continue;
    const last = out[out.length - 1];
    if (last && JSON.stringify(last.run.link) === JSON.stringify(run.link) && runs[runs.indexOf(run) - 1] === last.run)
      last.text += run.text;
    else out.push({ run, text: run.text });
  }
  return out;
}

/**
 * The type a text draws in, for contrast: the layer as it is, or for formatted text one version per distinct run
 * style (its colour, size, weight and highlight over the layer's), named by its first words.
 */
function contrastVariants(node: NodeData): { node: NodeData; label: string | null }[] {
  if (!node.runs) return [{ node, label: null }];
  const seen = new Map<string, { node: NodeData; label: string | null }>();
  for (const run of node.runs) {
    if (!/\S/.test(run.text)) continue;
    const key = JSON.stringify(run.styles ?? {});
    if (seen.has(key)) continue;
    const label = run.text
      .replace(/\s+/g, " ")
      .replace(/^[\s.,;:!?]+|[\s.,;:!?]+$/g, "")
      .slice(0, 24);
    seen.set(key, { node: { ...node, styles: { ...node.styles, ...(run.styles ?? {}) } }, label });
  }
  return [...seen.values()];
}

/** What a link or button is called: its label, else its text and its images' alt text. */
export function accessibleName(doc: CanvasDoc, code: SemanticCode, node: NodeData): string {
  if (node.semantics?.ariaLabel) return node.semantics.ariaLabel;
  const parts: string[] = [];
  for (const id of doc.subtreeIds(node.id)) {
    const layer = doc.node(id);
    if (!layer || layer.hidden) continue;
    if (layer.type === "text") parts.push(layer.text ?? "");
    else if (id !== node.id && layer.semantics?.ariaLabel) parts.push(layer.semantics.ariaLabel);
    else if (code.element(id).tag === "img" && layer.semantics?.alt) parts.push(layer.semantics.alt);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 };

/** Inherited text styles: the nearest of the node and its ancestors that sets the property. */
function inherited(doc: CanvasDoc, node: NodeData, prop: string): string | undefined {
  for (let at: NodeData | null = node; at; at = at.parentId ? doc.node(at.parentId) : null) {
    const value = at.styles[prop];
    if (value && value !== "inherit") return value;
  }
  return undefined;
}

/**
 * A text layer's colour against what is behind it, both opaque after compositing, or null when something behind it
 * isn't a flat colour (an image, a gradient, a shader) and the ratio can't be known.
 */
export function textContrast(
  doc: CanvasDoc,
  node: NodeData,
  resolve: (value: string | undefined) => string | undefined,
): { ratio: number; large: boolean; text: RGBA; background: RGBA } | null {
  if (node.styles.backgroundClip === "text" || node.styles.WebkitBackgroundClip === "text") return null;
  // Backgrounds from the page down: the frame's, then each ancestor's, then the text's own.
  const chain: NodeData[] = [];
  for (let at: NodeData | null = node; at; at = at.parentId ? doc.node(at.parentId) : null) chain.unshift(at);
  let background = WHITE;
  for (const layer of chain) {
    if (layer.shader) return null;
    const image = resolve(layer.styles.backgroundImage);
    if (image && image !== "none") return null;
    const fill = parseCssColor(resolve(layer.styles.backgroundColor ?? layer.styles.background));
    if (layer.styles.background && !fill && !/^(none|transparent)$/.test(layer.styles.background.trim())) return null;
    if (fill) background = composite(fill, background);
  }
  const color = parseCssColor(resolve(inherited(doc, node, "color") ?? "#000000"));
  if (!color) return null;
  const opacity = Number(node.styles.opacity ?? 1);
  const text = composite({ ...color, a: color.a * (Number.isFinite(opacity) ? opacity : 1) }, background);
  const sizeValue = resolve(inherited(doc, node, "fontSize")) ?? "16px";
  const size = /rem$/.test(sizeValue) ? Number.parseFloat(sizeValue) * 16 : (px(sizeValue) ?? 16);
  const weightValue = resolve(inherited(doc, node, "fontWeight")) ?? "400";
  const weight = weightValue === "bold" ? 700 : weightValue === "normal" ? 400 : Number(weightValue) || 400;
  return { ratio: contrastRatio(text, background), large: isLargeText(size, weight), text, background };
}
