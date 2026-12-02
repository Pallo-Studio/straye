import {
  ANIMATION_PRESETS,
  type Animation,
  animationPreset,
  normalizeAnimation,
  normalizeAnimations,
  presetAnimation,
} from "@straye/doc";
import { ToolError } from "./results";
import { type Handler, indicators, ok } from "./room-tools";

// The animation tools (animation-tool-definitions.ts): shared keyframes on the file's shell, and the animations
// layers play. set_keyframes and list_animation_presets run on the shell (page-ops.ts SHELL_TOOLS); set_animation on
// the pages its layers are on.

const TIMING = ["duration", "delay", "easing", "iterations", "direction", "fillMode", "trigger", "posterTime"] as const;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** The animations a set_animation call asks for: its list, or one of a preset with the timing it gave. */
function requested(args: Record<string, unknown>): Animation[] {
  const preset = typeof args.preset === "string" ? args.preset.trim() : "";
  try {
    if (preset) {
      if (args.animations !== undefined && args.animations !== null)
        throw new Error("Give animations or a preset, not both.");
      if (!animationPreset(preset))
        throw new Error(
          `There is no preset "${preset}". Presets: ${ANIMATION_PRESETS.map((entry) => entry.id).join(", ")}.`,
        );
      const timing: Partial<Animation> = {};
      for (const key of TIMING) if (args[key] !== undefined) Object.assign(timing, { [key]: args[key] });
      return [normalizeAnimation(presetAnimation(preset, timing))];
    }
    if (args.animations === undefined) throw new Error("Give animations (a list; [] removes them) or a preset.");
    return args.animations === null ? [] : normalizeAnimations(args.animations);
  } catch (error) {
    throw new ToolError(error instanceof Error ? error.message : String(error));
  }
}

export const animationTools: Record<string, Handler> = {
  async list_animation_presets() {
    return ok({
      presets: ANIMATION_PRESETS.map((preset) => ({
        id: preset.id,
        label: preset.label,
        description: preset.description,
        keyframes: preset.css,
        defaults: preset.defaults,
      })),
    });
  },

  async set_keyframes(doc, call) {
    // Not in the tool's schema, so agents can't send it: paged-mcp.ts writeHtml's <style> @keyframes, imported on the
    // shell under the names the page's own import will pick (rise-2 when the file has other "rise" keyframes).
    if (typeof call.args.stylesheet === "string") {
      const { imported, renamed } = doc.importKeyframes(call.args.stylesheet);
      return ok({ imported, renamed }, { touched: [], wrote: imported.length > 0 });
    }
    const name = String(call.args.name ?? "").trim();
    const rename = typeof call.args.rename === "string" ? call.args.rename : undefined;
    const css = call.args.css;
    if (css === undefined && rename === undefined)
      throw new ToolError("Give css (the keyframes body, or null to delete them), a rename, or both.");
    const existing = doc.keyframes().find((entry) => entry.name === name);
    if (css === undefined && !existing) throw new ToolError(`There are no keyframes named "${name}" to rename.`);
    if (css === null && !existing && rename === undefined)
      throw new ToolError(`There are no keyframes named "${name}" to delete.`);
    const result = doc.setKeyframes(name, typeof css === "string" ? css : null, rename ? { rename } : {});
    return ok(
      css === null && rename === undefined
        ? { deleted: name }
        : { name: result.name, css: result.css, ...(rename && rename !== name ? { renamedFrom: name } : {}) },
      { touched: [], wrote: true },
    );
  },

  async set_animation(doc, call) {
    const ids = strings(call.args.nodeIds);
    if (!ids.length) throw new ToolError("No nodeIds provided");
    const animations = requested(call.args);
    const known = new Set(doc.keyframes().map((entry) => entry.name));
    const unknown = animations.filter((entry) => !known.has(entry.name) && !animationPreset(entry.name));
    if (unknown.length)
      throw new ToolError(
        `No keyframes or preset named ${unknown.map((entry) => `"${entry.name}"`).join(", ")}. Create them with set_keyframes, or use a preset (list_animation_presets).`,
      );
    const updates: { nodeId: string; animation: Animation[] }[] = [];
    const errors: { nodeId: string; error: string }[] = [];
    for (const nodeId of ids) {
      if (!doc.node(nodeId)) {
        errors.push({ nodeId, error: `Node not found: ${nodeId}` });
        continue;
      }
      doc.setAnimation([nodeId], animations);
      updates.push({ nodeId, animation: doc.requireNode(nodeId).animation ?? [] });
    }
    const done = updates.map((update) => update.nodeId);
    return ok(
      { updates, ...(errors.length ? { errors } : {}) },
      { touched: indicators(doc, done), wrote: done.length > 0 },
    );
  },
};
