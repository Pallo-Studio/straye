import {
  type CanvasDoc,
  type Embed,
  type EmbedInputValue,
  type NodeData,
  normalizeEmbed,
  normalizeEmbedInputs,
  normalizeSplineVariables,
  type RiveEmbed,
  type SplineEmbed,
  type SplineVariableValue,
} from "@straye/doc";
import type { RiveContents } from "../../rive-scene";
import { ToolError } from "./results";
import { type Handler, indicators, ok, type RoomCall } from "./room-tools";
import type { SplineSceneContents } from "./spline-place";

// The embed tools (embed-tool-definitions.ts), on the page their layers are on. place_rive's file and place_spline's
// scene are stored before they get here (tools.ts): the call arrives with the stored file's URL (`asset`, `scene`),
// and with what it holds in `contents` when the deployment's renderer could read it.

const ROOT = "root_node_";
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const fail = (error: unknown): never => {
  throw new ToolError(error instanceof Error ? error.message : String(error));
};

/** Checks the names an embed plays against the file, when its contents are known, and picks its artboard. */
function chosenArtboard(contents: RiveContents | null, embed: RiveEmbed) {
  if (!contents) return null;
  const artboard = embed.artboard
    ? contents.artboards.find((entry) => entry.name === embed.artboard)
    : contents.artboards[0];
  if (!artboard)
    throw new ToolError(
      embed.artboard
        ? `The Rive file has no artboard "${embed.artboard}". Its artboards: ${contents.artboards.map((entry) => entry.name).join(", ")}.`
        : "The Rive file has no artboards.",
    );
  if (embed.stateMachine && !artboard.stateMachines.some((entry) => entry.name === embed.stateMachine))
    throw new ToolError(
      `The artboard "${artboard.name}" has no state machine "${embed.stateMachine}". Its state machines: ${artboard.stateMachines.map((entry) => entry.name).join(", ") || "none"}.`,
    );
  if (embed.animation && !artboard.animations.includes(embed.animation))
    throw new ToolError(
      `The artboard "${artboard.name}" has no animation "${embed.animation}". Its animations: ${artboard.animations.join(", ") || "none"}.`,
    );
  return artboard;
}

/** The inputs of the state machine an embed plays, from the file's contents. */
function inputsOf(contents: RiveContents | null, embed: RiveEmbed) {
  const artboard = chosenArtboard(contents, embed);
  if (!artboard || embed.animation) return null;
  const machine = embed.stateMachine
    ? artboard.stateMachines.find((entry) => entry.name === embed.stateMachine)
    : artboard.stateMachines[0];
  return machine ? { stateMachine: machine.name, inputs: machine.inputs } : null;
}

function embedLayer(doc: CanvasDoc, id: string): NodeData {
  const node = doc.node(id);
  if (!node) throw new ToolError(`Node not found: ${id}`);
  if (node.type !== "frame" && node.type !== "rectangle")
    throw new ToolError(`"${node.name}" is a ${node.type}: embeds go on frames and rectangles.`);
  return node;
}

/**
 * Puts an embed on the layer the call names (nodeId), or on a new frame: in parentId, or top-level on the page.
 * Answers the layer and whether it was made.
 */
function placeEmbed(
  doc: CanvasDoc,
  call: RoomCall,
  embed: Embed,
  defaults: { width: number; height: number; name: string },
): { id: string; created: boolean } {
  const args = call.args;
  const target = typeof args.nodeId === "string" && args.nodeId ? args.nodeId : null;
  if (target) {
    embedLayer(doc, target);
    doc.setEmbed([target], embed);
    return { id: target, created: false };
  }
  const width = typeof args.width === "number" ? args.width : defaults.width;
  const height = typeof args.height === "number" ? args.height : defaults.height;
  const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : defaults.name;
  const parent = typeof args.parentId === "string" && args.parentId ? args.parentId : null;
  if (!parent || parent.startsWith(ROOT)) {
    const pageId = parent ? parent.slice(ROOT.length) : typeof args.pageId === "string" ? args.pageId : "";
    const page = pageId || call.focus?.pageId || doc.pages()[0]?.id;
    if (!page || !doc.page(page)) throw new ToolError(`Page not found: "${pageId}".`);
    const id = doc.createArtboard(page, { name, styles: { width, height } });
    doc.setEmbed([id], embed);
    return { id, created: true };
  }
  const node = doc.node(parent);
  if (!node) throw new ToolError(`Node not found: ${parent}`);
  if (node.type !== "frame") throw new ToolError(`"${node.name}" can't have children: give a frame as parentId.`);
  const [made] = doc.writeHtml([{ type: "frame", name, styles: { width, height }, embed }], { parentId: parent });
  if (!made) throw new ToolError("The frame wasn't made.");
  return { id: made, created: true };
}

export const embedTools: Record<string, Handler> = {
  async place_rive(doc, call) {
    const args = call.args;
    const contents = (args.contents as RiveContents | undefined) ?? null;
    let embed: RiveEmbed;
    try {
      embed = normalizeEmbed({
        kind: "rive",
        asset: args.asset,
        ...(typeof args.fileName === "string" ? { name: args.fileName } : {}),
        artboard: args.artboard,
        stateMachine: args.stateMachine,
        animation: args.animation,
        fit: args.fit,
        alignment: args.alignment,
        inputs: args.inputs,
        posterTime: args.posterTime,
      }) as RiveEmbed;
    } catch (error) {
      return fail(error);
    }
    const artboard = chosenArtboard(contents, embed);
    if (artboard) {
      embed = { ...embed, width: Math.round(artboard.width), height: Math.round(artboard.height) };
      // The file's first state machine, named, so the layer keeps playing it whatever the file gains later.
      if (!embed.stateMachine && !embed.animation && artboard.stateMachines[0])
        embed.stateMachine = artboard.stateMachines[0].name;
    }
    const { id, created } = placeEmbed(doc, call, embed, {
      width: embed.width ?? 400,
      height: embed.height ?? 400,
      name: embed.name?.replace(/\.riv$/i, "") ?? "Rive",
    });
    const node = doc.requireNode(id);
    const machine = inputsOf(contents, embed);
    return ok(
      {
        nodeId: id,
        name: node.name,
        created,
        embed: node.embed,
        ...(contents
          ? {
              artboards: contents.artboards.map((entry) => ({
                name: entry.name,
                width: entry.width,
                height: entry.height,
                stateMachines: entry.stateMachines.map((sm) => sm.name),
                animations: entry.animations,
              })),
            }
          : {
              note:
                typeof args.unread === "string"
                  ? `The file couldn't be read to list its artboards and inputs (${args.unread}), so the names given weren't checked.`
                  : "This deployment has no renderer to read the file with, so its artboards and inputs aren't listed and the names given weren't checked.",
            }),
        ...(machine ? { stateMachine: machine.stateMachine, inputs: machine.inputs } : {}),
      },
      { touched: indicators(doc, [id]), wrote: true },
    );
  },

  async place_spline(doc, call) {
    const args = call.args;
    const contents = (args.contents as SplineSceneContents | undefined) ?? null;
    let embed: SplineEmbed;
    try {
      embed = normalizeEmbed({
        kind: "spline",
        scene: args.scene,
        sourceUrl: args.sourceUrl,
        name: typeof args.name === "string" && args.name.trim() ? args.name.trim() : "Spline scene",
        variables: args.variables,
        zoom: args.zoom,
        posterTime: args.posterTime,
      }) as SplineEmbed;
    } catch (error) {
      return fail(error);
    }
    // Variables the scene doesn't have would do nothing: say so while the agent can fix the name.
    if (contents && embed.variables) {
      const unknown = Object.keys(embed.variables).filter((name) => !(name in contents.variables));
      if (unknown.length)
        throw new ToolError(
          `The Spline scene has no variable ${unknown.map((name) => `"${name}"`).join(", ")}. Its variables: ${Object.keys(contents.variables).join(", ") || "none"}.`,
        );
    }
    const { id, created } = placeEmbed(doc, call, embed, {
      width: 800,
      height: 600,
      name: embed.name ?? "Spline scene",
    });
    const node = doc.requireNode(id);
    return ok(
      {
        nodeId: id,
        name: node.name,
        created,
        embed: node.embed,
        ...(contents
          ? { variables: contents.variables, events: contents.events }
          : {
              note:
                typeof args.unread === "string"
                  ? `The scene couldn't be read to list its variables and events (${args.unread}), so the names given weren't checked.`
                  : "This deployment has no renderer to read the scene with, so its variables and events aren't listed and the names given weren't checked.",
            }),
      },
      { touched: indicators(doc, [id]), wrote: true },
    );
  },

  async set_embed_inputs(doc, call) {
    const ids = strings(call.args.nodeIds);
    if (!ids.length) throw new ToolError("No nodeIds provided");
    const raw = call.args.inputs;
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new ToolError('inputs is an object of input names to values, like {"volume":60}.');
    // Checked for each kind the layers have: Rive inputs take numbers and booleans, Spline variables text too.
    let rive: Record<string, EmbedInputValue> | null = null;
    let spline: Record<string, SplineVariableValue> | null = null;
    const cleared = Object.entries(raw as Record<string, unknown>)
      .filter(([, value]) => value === null)
      .map(([name]) => name);
    type Values = Record<string, EmbedInputValue | SplineVariableValue>;
    const updates: { nodeId: string; inputs: Values }[] = [];
    const errors: { nodeId: string; error: string }[] = [];
    // Every kind the layers have is checked before the first write, so a call that fails changes nothing.
    try {
      for (const nodeId of ids) {
        const kind = doc.node(nodeId)?.embed?.kind;
        if (kind === "spline") spline ??= normalizeSplineVariables(raw);
        else if (kind) rive ??= normalizeEmbedInputs(raw);
      }
    } catch (error) {
      return fail(error);
    }
    for (const nodeId of ids) {
      const node = doc.node(nodeId);
      if (!node) {
        errors.push({ nodeId, error: `Node not found: ${nodeId}` });
        continue;
      }
      const embed = node.embed;
      if (!embed) {
        errors.push({ nodeId, error: `"${node.name}" has no embed. Put one on it with place_rive or place_spline.` });
        continue;
      }
      const given = (embed.kind === "spline" ? spline : rive) ?? {};
      const current: Values | undefined = embed.kind === "spline" ? embed.variables : embed.inputs;
      const values: Values = call.args.replace ? {} : { ...current };
      for (const name of cleared) delete values[name];
      Object.assign(values, given);
      let next: Embed;
      if (embed.kind === "spline") {
        next = { ...embed, variables: values as Record<string, SplineVariableValue> };
        if (!Object.keys(values).length) delete next.variables;
      } else {
        next = { ...embed, inputs: values as Record<string, EmbedInputValue> };
        if (!Object.keys(values).length) delete next.inputs;
      }
      doc.setEmbed([nodeId], next);
      const after = doc.requireNode(nodeId).embed;
      updates.push({
        nodeId,
        inputs: (after?.kind === "spline" ? after.variables : after?.kind === "rive" ? after.inputs : undefined) ?? {},
      });
    }
    const done = updates.map((update) => update.nodeId);
    return ok(
      { updates, ...(errors.length ? { errors } : {}) },
      { touched: indicators(doc, done), wrote: done.length > 0 },
    );
  },
};
