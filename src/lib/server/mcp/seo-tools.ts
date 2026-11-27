import {
  type AuditSeverity,
  auditPage,
  type CanvasDoc,
  headHtml,
  headTags,
  isVirtualId,
  JSON_LD_PRESETS,
  type JsonLdBlock,
  type JsonLdPreset,
  jsonLdPreset,
  type NodeData,
  resolveSeo,
  resolveTokenRefs,
  SEO_LIMITS,
  SemanticCode,
  type SemanticsPatch,
  setPageSeo,
  setSemantics,
  splitVirtualId,
} from "@straye/doc";
import { absoluteAssetUrls } from "./jsx";
import { ToolError } from "./results";
import { type Handler, indicators, ok, type RoomCall } from "./room-tools";

// The SEO tools (seo-tool-definitions.ts), run in the file's room like the other node tools.

/** The page (top-level frame) a node is in. */
function pageFrame(doc: CanvasDoc, nodeId: string): NodeData {
  if (!nodeId || !doc.has(nodeId))
    throw new ToolError(`Node not found: "${nodeId}". Use get_basic_info to list the artboards (pages).`);
  const id = isVirtualId(nodeId) ? splitVirtualId(nodeId).instanceId : nodeId;
  const top = doc.topLevelOf(id);
  // A breakpoint's page SEO is its base design's: one page at every width.
  const frame = doc.node(doc.rawNode(top)?.breakpoint?.baseId ?? top);
  if (frame?.type !== "frame" || !doc.isArtboard(top))
    throw new ToolError(
      `"${doc.node(nodeId)?.name ?? nodeId}" is not inside a page: page SEO belongs to top-level frames.`,
    );
  return frame;
}

/** The frame to audit when none is named: the selection's page, or the only one on the page in view. */
function focusedFrame(doc: CanvasDoc, call: RoomCall): NodeData {
  const selected = call.focus?.selection.find((id) => doc.has(id));
  if (selected) return pageFrame(doc, selected);
  const pageId = call.focus?.pageId;
  const frames = pageId ? doc.childIds(null, pageId).filter((id) => doc.isArtboard(id)) : [];
  if (frames.length === 1) return pageFrame(doc, frames[0] as string);
  throw new ToolError("Pass nodeId: the page's top-level frame (get_basic_info lists them).");
}

function seoReport(doc: CanvasDoc, frame: NodeData, origin: string) {
  const resolved = resolveSeo(frame);
  const theme = resolved.themeColor ? resolveTokenRefs(resolved.themeColor, doc.tokenDeclarations("light")) : "";
  return {
    frameId: frame.id,
    name: frame.name,
    path: resolved.path,
    seo: frame.seo ?? {},
    resolved: {
      title: resolved.title,
      description: resolved.description,
      socialTitle: resolved.socialTitle,
      socialDescription: resolved.socialDescription,
      socialImage: resolved.image?.url ?? null,
      robots: resolved.robots ?? "index, follow",
      lang: resolved.lang || null,
    },
    lengths: {
      title: { length: resolved.title.length, ...SEO_LIMITS.title },
      description: { length: resolved.description.length, ...SEO_LIMITS.description },
    },
    head: absoluteAssetUrls(headHtml(headTags(resolved, { themeColor: theme }), ""), origin),
  };
}

const SEVERITY_RANK: Record<AuditSeverity, number> = { error: 0, warning: 1, info: 2 };

/** JSON-LD given as an object is stored as its JSON text. */
function jsonLdInput(raw: unknown): JsonLdBlock[] | null | undefined {
  if (raw === undefined || raw === null) return raw as null | undefined;
  return (raw as { preset?: string; json: unknown }[]).map((block) => ({
    preset: (block.preset ?? "Custom") as JsonLdBlock["preset"],
    json: typeof block.json === "string" ? block.json : JSON.stringify(block.json, null, 2),
  }));
}

function refused(error: unknown): never {
  throw new ToolError(error instanceof Error ? error.message : String(error));
}

export const seoTools: Record<string, Handler> = {
  async get_page_seo(doc, call) {
    const frame = pageFrame(doc, String(call.args.nodeId ?? ""));
    return ok(seoReport(doc, frame, call.origin), { touched: indicators(doc, [frame.id]) });
  },

  async set_page_seo(doc, call) {
    const frame = pageFrame(doc, String(call.args.nodeId ?? ""));
    const input = { ...((call.args.seo as Record<string, unknown> | undefined) ?? {}) };
    if ("jsonLd" in input) input.jsonLd = jsonLdInput(input.jsonLd);
    const presets = (call.args.addJsonLdPresets as JsonLdPreset[] | undefined) ?? [];
    // A social image given as a frame (no url) is drawn by Browser Rendering after the rest is written, stored with
    // the file's uploads and set then (handler.ts), as the editor's Render frame does.
    const image = input.socialImage as { url?: unknown; frameId?: unknown; alt?: unknown } | null | undefined;
    let render: { sourceId: string; alt?: string } | null = null;
    if (image && typeof image === "object" && !image.url) {
      const sourceId = typeof image.frameId === "string" ? image.frameId : "";
      const source = sourceId ? doc.node(sourceId) : null;
      if (source?.type !== "frame")
        throw new ToolError("socialImage needs a url, or a frameId naming a frame to render at 1200 by 630.");
      render = { sourceId, ...(typeof image.alt === "string" && image.alt.trim() ? { alt: image.alt.trim() } : {}) };
      delete input.socialImage;
    }
    try {
      if (presets.length) {
        const current =
          (input.jsonLd as JsonLdBlock[] | undefined) ?? (call.args.replace ? [] : (frame.seo?.jsonLd ?? []));
        const draft = resolveSeo({ name: frame.name, seo: { ...frame.seo, ...(input as object) } });
        const context = {
          name: draft.title,
          url: draft.canonical,
          description: draft.description,
          image: draft.image?.url ?? "",
          siteName: draft.siteName,
        };
        input.jsonLd = [
          ...current,
          ...presets
            .filter((preset) => (JSON_LD_PRESETS as readonly string[]).includes(preset))
            .map((preset) => ({ preset, json: JSON.stringify(jsonLdPreset(preset, context), null, 2) })),
        ];
      }
      setPageSeo(doc, frame.id, input, { replace: call.args.replace === true });
    } catch (error) {
      refused(error);
    }
    if (render)
      return {
        job: { kind: "socialImage", pageId: frame.id, ...render },
        touched: indicators(doc, [frame.id]),
        wrote: true,
      };
    const after = doc.requireNode(frame.id);
    const seoRules = new Set([
      "title-missing",
      "title-length",
      "description-missing",
      "description-length",
      "social-image",
      "json-ld-sample",
      "lang-missing",
    ]);
    const findings = auditPage(doc, frame.id)
      .findings.filter((finding) => seoRules.has(finding.rule))
      .map(({ rule, severity, message, hint }) => ({ rule, severity, message, hint }));
    return ok(
      { ...seoReport(doc, after, call.origin), findings },
      { touched: indicators(doc, [frame.id]), wrote: true },
    );
  },

  async set_semantics(doc, call) {
    const updates = (call.args.updates as { nodeIds: string[]; semantics: SemanticsPatch }[]) ?? [];
    const results: Record<string, unknown>[] = [];
    const errors: { nodeId: string; error: string }[] = [];
    const touched: string[] = [];
    for (const update of updates) {
      for (const nodeId of update.nodeIds) {
        if (!doc.has(nodeId)) {
          errors.push({ nodeId, error: "Node not found. Use get_tree_summary or get_children for valid IDs." });
          continue;
        }
        try {
          setSemantics(doc, [nodeId], update.semantics);
          touched.push(nodeId);
        } catch (error) {
          errors.push({ nodeId, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    const code = new SemanticCode(doc, "html");
    for (const nodeId of [...new Set(touched)]) {
      const node = doc.requireNode(nodeId);
      const element = code.element(nodeId);
      results.push({
        nodeId,
        name: node.name,
        semantics: node.semantics ?? {},
        // What the code writes: the stored tag, else the one the name suggests, after validity fixes.
        htmlTag: element.tag,
        htmlAttributes: Object.fromEntries(element.attrs),
      });
    }
    if (!results.length && errors.length) throw new ToolError(JSON.stringify({ errors }));
    return ok(
      { updated: results, ...(errors.length ? { errors } : {}) },
      { touched: indicators(doc, touched), wrote: results.length > 0 },
    );
  },

  async audit_page(doc, call) {
    const frame =
      typeof call.args.nodeId === "string" && call.args.nodeId
        ? pageFrame(doc, call.args.nodeId)
        : focusedFrame(doc, call);
    const min = (call.args.minSeverity as AuditSeverity | undefined) ?? "info";
    const result = auditPage(doc, frame.id);
    const findings = result.findings
      .filter((finding) => SEVERITY_RANK[finding.severity] <= SEVERITY_RANK[min])
      .map(({ rule, severity, message, hint, nodeId, nodeName, mode, ratio, needs }) => ({
        rule,
        severity,
        message,
        hint,
        nodeId,
        nodeName,
        ...(mode ? { mode, ratio, needs } : {}),
      }));
    const count = (severity: AuditSeverity) =>
      result.findings.filter((finding) => finding.severity === severity).length;
    return ok(
      {
        frameId: frame.id,
        name: frame.name,
        summary: { errors: count("error"), warnings: count("warning"), info: count("info") },
        findings,
        passed: result.passed,
        skipped: result.skipped.map((rule) => ({ rule, reason: "Not a phone sized page (480 px wide or less)." })),
      },
      { touched: indicators(doc, [frame.id]) },
    );
  },
};
