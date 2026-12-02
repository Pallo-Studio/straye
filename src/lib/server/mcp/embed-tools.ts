import { type CanvasDoc, type Embed, type NodeData, normalizeEmbed, normalizeEmbedInputs } from "@straye/doc";
import type { RiveContents } from "../../rive-scene";
import { ToolError } from "./results";
import { type Handler, indicators, ok } from "./room-tools";

// The Rive embed tools (embed-tool-definitions.ts), on the page their layers are on. place_rive's file is stored
// before it gets here (tools.ts placeRive): the call arrives with the stored asset's URL in `asset`, and with what the
// file holds in `contents` when the deployment's renderer could read it.

const ROOT = "root_node_";
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const fail = (error: unknown): never => {
  throw new ToolError(error instanceof Error ? error.message : String(error));
};

/** Checks the names an embed plays against the file, when its contents are known, and picks its artboard. */
function chosenArtboard(contents: RiveContents | null, embed: Embed) {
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
function inputsOf(contents: RiveContents | null, embed: Embed) {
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
    throw new ToolError(`"${node.name}" is a ${node.type}: Rive embeds go on frames and rectangles.`);
  return node;
}

export const embedTools: Record<string, Handler> = {
  async place_rive(doc, call) {
    const args = call.args;
    const contents = (args.contents as RiveContents | undefined) ?? null;
    let embed: Embed;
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
      });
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
    const target = typeof args.nodeId === "string" && args.nodeId ? args.nodeId : null;
    let id: string;
    let created = false;
    if (target) {
      embedLayer(doc, target);
      doc.setEmbed([target], embed);
      id = target;
    } else {
      const width = typeof args.width === "number" ? args.width : (embed.width ?? 400);
      const height = typeof args.height === "number" ? args.height : (embed.height ?? 400);
      const name =
        typeof args.name === "string" && args.name.trim()
          ? args.name.trim()
          : (embed.name?.replace(/\.riv$/i, "") ?? "Rive");
      const parent = typeof args.parentId === "string" && args.parentId ? args.parentId : null;
      const spec = { type: "frame" as const, name, styles: { width, height }, embed };
      if (!parent || parent.startsWith(ROOT)) {
        const pageId = parent ? parent.slice(ROOT.length) : typeof args.pageId === "string" ? args.pageId : "";
        const page = pageId || call.focus?.pageId || doc.pages()[0]?.id;
        if (!page || !doc.page(page)) throw new ToolError(`Page not found: "${pageId}".`);
        id = doc.createArtboard(page, { name, styles: { width, height } });
        doc.setEmbed([id], embed);
      } else {
        const node = doc.node(parent);
        if (!node) throw new ToolError(`Node not found: ${parent}`);
        if (node.type !== "frame") throw new ToolError(`"${node.name}" can't have children: give a frame as parentId.`);
        const [made] = doc.writeHtml([spec], { parentId: parent });
        if (!made) throw new ToolError("The frame wasn't made.");
        id = made;
      }
      created = true;
    }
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

  async set_embed_inputs(doc, call) {
    const ids = strings(call.args.nodeIds);
    if (!ids.length) throw new ToolError("No nodeIds provided");
    const raw = call.args.inputs;
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new ToolError('inputs is an object of input names to values, like {"volume":60}.');
    let given: Record<string, number | boolean>;
    try {
      given = normalizeEmbedInputs(raw);
    } catch (error) {
      return fail(error);
    }
    const cleared = Object.entries(raw as Record<string, unknown>)
      .filter(([, value]) => value === null)
      .map(([name]) => name);
    const updates: { nodeId: string; inputs: Record<string, number | boolean> }[] = [];
    const errors: { nodeId: string; error: string }[] = [];
    for (const nodeId of ids) {
      const node = doc.node(nodeId);
      if (!node) {
        errors.push({ nodeId, error: `Node not found: ${nodeId}` });
        continue;
      }
      if (!node.embed) {
        errors.push({ nodeId, error: `"${node.name}" has no embed. Put one on it with place_rive.` });
        continue;
      }
      const inputs: Record<string, number | boolean> = call.args.replace ? {} : { ...node.embed.inputs };
      for (const name of cleared) delete inputs[name];
      Object.assign(inputs, given);
      const next: Embed = { ...node.embed };
      if (Object.keys(inputs).length) next.inputs = inputs;
      else delete next.inputs;
      doc.setEmbed([nodeId], next);
      updates.push({ nodeId, inputs: doc.requireNode(nodeId).embed?.inputs ?? {} });
    }
    const done = updates.map((update) => update.nodeId);
    return ok(
      { updates, ...(errors.length ? { errors } : {}) },
      { touched: indicators(doc, done), wrote: done.length > 0 },
    );
  },
};
