import {
  baseOf,
  breakpointFrames,
  breakpointKey,
  breakpointOverrideList,
  type CanvasDoc,
  canHaveBreakpoints,
  createBreakpoint,
  isVirtualId,
  PATH_SEP,
  rangeLabel,
  resetBreakpointOverrides,
  type StyleInput,
  setBreakpointFrom,
  splitVirtualId,
} from "@straye/doc";
import { ToolError } from "./results";
import { type Handler, indicators, ok } from "./room-tools";

// The breakpoint tools (breakpoint-tool-definitions.ts), run in the file's room like the other node tools.

/** The design a node belongs to: the top-level frame holding it, when it is a base or a breakpoint. */
function designOf(doc: CanvasDoc, nodeId: string): string {
  if (!doc.has(nodeId)) throw new ToolError(`Node not found: ${nodeId}`);
  const frame = isVirtualId(nodeId) ? splitVirtualId(nodeId).instanceId : doc.topLevelOf(nodeId);
  const top = doc.topLevelOf(frame);
  const raw = doc.rawNode(top);
  if (!raw || !(raw.breakpoint || canHaveBreakpoints(raw)))
    throw new ToolError(
      `"${doc.node(nodeId)?.name ?? nodeId}" is not in a page design. Breakpoints belong to a top-level frame that is not an instance.`,
    );
  return top;
}

function frameList(doc: CanvasDoc, id: string, withOverrides: boolean) {
  return breakpointFrames(doc, id).map((frame) => {
    const overrides = frame.base ? [] : breakpointOverrideList(doc, frame.id);
    return {
      id: frame.id,
      name: frame.name,
      width: frame.width,
      from: frame.from,
      range: rangeLabel(frame),
      base: frame.base,
      minWidth: frame.minWidth,
      maxWidth: frame.maxWidth,
      media: frame.media,
      ...(frame.base ? {} : { overrideCount: overrides.length }),
      ...(withOverrides && !frame.base ? { overrides } : {}),
    };
  });
}

/** A layer of a breakpoint by its base layer ID or its ID inside the breakpoint; the frame itself when omitted. */
function layerIn(doc: CanvasDoc, breakpointId: string, nodeId: string | undefined): string {
  if (!nodeId || nodeId === breakpointId) return breakpointId;
  const id = nodeId.startsWith(`${breakpointId}${PATH_SEP}`) ? nodeId : `${breakpointId}${PATH_SEP}${nodeId}`;
  if (!doc.has(id))
    throw new ToolError(
      `Layer not found in breakpoint ${breakpointId}: ${nodeId}. Use the base design's layer IDs (get_tree_summary on the base lists them).`,
    );
  return id;
}

export const breakpointTools: Record<string, Handler> = {
  async list_breakpoints(doc, call) {
    const design = designOf(doc, String(call.args.nodeId ?? ""));
    const baseId = baseOf(doc, design);
    return ok({
      baseId,
      frames: frameList(doc, baseId, call.args.withOverrides === true),
      note: "Widest first. Narrower breakpoints inherit the overrides of the wider ones between them and the base.",
    });
  },

  async create_breakpoint(doc, call) {
    const design = designOf(doc, String(call.args.nodeId ?? ""));
    const width = Number(call.args.width);
    const name = typeof call.args.name === "string" ? call.args.name : undefined;
    const from = typeof call.args.from === "number" ? call.args.from : undefined;
    let id: string;
    try {
      id = createBreakpoint(doc, design, { width, ...(name ? { name } : {}), ...(from !== undefined ? { from } : {}) });
    } catch (error) {
      throw new ToolError(error instanceof Error ? error.message : String(error));
    }
    const baseId = baseOf(doc, id);
    const frame = frameList(doc, baseId, false).find((entry) => entry.id === id);
    return ok(
      {
        breakpointId: id,
        baseId,
        ...frame,
        frames: frameList(doc, baseId, false).map(({ id, name, width }) => ({ id, name, width })),
      },
      { touched: indicators(doc, [id]), wrote: true },
    );
  },

  async set_breakpoint_overrides(doc, call) {
    const breakpointId = String(call.args.breakpointId ?? "");
    const raw = doc.rawNode(breakpointId);
    if (!raw) throw new ToolError(`Node not found: ${breakpointId}`);
    const from = typeof call.args.from === "number" ? call.args.from : undefined;
    // The base design takes a range too, and nothing else here: it has no overrides of its own.
    if (!raw.breakpoint && from !== undefined && doc.breakpointIds(breakpointId).length) {
      if (call.args.overrides || call.args.reset || call.args.width !== undefined || call.args.name !== undefined)
        throw new ToolError(
          "On the base design, set_breakpoint_overrides only takes from. Edit the base itself with update_styles.",
        );
      try {
        setBreakpointFrom(doc, breakpointId, from);
      } catch (error) {
        throw new ToolError(error instanceof Error ? error.message : String(error));
      }
      return ok(
        { baseId: breakpointId, applied: ["from"], frames: frameList(doc, breakpointId, false) },
        { touched: indicators(doc, [breakpointId]), wrote: true },
      );
    }
    if (!raw.breakpoint)
      throw new ToolError(
        `"${raw.name}" is not a breakpoint. Use list_breakpoints to find a design's breakpoints, or create_breakpoint.`,
      );
    if (
      from !== undefined &&
      breakpointFrames(doc, breakpointId).some((frame) => frame.id !== breakpointId && frame.from === Math.round(from))
    )
      throw new ToolError(`Another frame of this design already starts at ${Math.round(from)} px.`);
    const applied: string[] = [];
    doc.transact(() => {
      if (call.args.reset === true) {
        resetBreakpointOverrides(doc, breakpointId);
        applied.push("reset");
      }
      if (typeof call.args.width === "number") {
        doc.updateStyles(breakpointId, { width: Math.round(call.args.width) });
        applied.push("width");
      }
      if (from !== undefined) {
        setBreakpointFrom(doc, breakpointId, from);
        applied.push("from");
      }
      if (typeof call.args.name === "string") {
        doc.rename(breakpointId, call.args.name);
        applied.push("name");
      }
      const overrides = Array.isArray(call.args.overrides) ? (call.args.overrides as Record<string, unknown>[]) : [];
      for (const entry of overrides) {
        const layer = layerIn(doc, breakpointId, typeof entry.nodeId === "string" ? entry.nodeId : undefined);
        if (entry.reset === true) resetBreakpointOverrides(doc, layer);
        if (entry.styles && typeof entry.styles === "object") {
          const set: StyleInput = {};
          const cleared: string[] = [];
          for (const [prop, value] of Object.entries(entry.styles as Record<string, unknown>)) {
            if (value === null || value === "") cleared.push(`styles.${prop}`);
            else if (typeof value === "string" || typeof value === "number") set[prop] = value;
          }
          if (Object.keys(set).length) doc.updateStyles(layer, set);
          if (cleared.length) resetBreakpointOverrides(doc, layer, cleared);
        }
        if (entry.text === null) resetBreakpointOverrides(doc, layer, ["text"]);
        else if (typeof entry.text === "string") {
          if (doc.node(layer)?.type !== "text") throw new ToolError(`"${doc.node(layer)?.name}" is not a text layer.`);
          doc.setText(layer, entry.text);
        }
        if (entry.hidden === null) resetBreakpointOverrides(doc, layer, ["hidden"]);
        else if (typeof entry.hidden === "boolean") doc.setHidden([layer], entry.hidden);
        applied.push(layer === breakpointId ? breakpointId : breakpointKey(doc, layer).key);
      }
    });
    if (!applied.length) throw new ToolError("Nothing to change: pass overrides, width, from, name or reset.");
    return ok(
      {
        breakpointId,
        applied,
        overrides: breakpointOverrideList(doc, breakpointId),
      },
      { touched: indicators(doc, [breakpointId]), wrote: true },
    );
  },
};
