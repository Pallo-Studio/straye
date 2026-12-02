import { ANIMATION_PRESETS, CanvasDoc, createComponent, createInstance, freezeAnimations } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { FakePagedFile } from "../paged-fakes";
import { runPagedCall } from "../paged-mcp";
import { animationPageScript } from "./animations";
import type { McpRoomCall } from "./room-rpc";
import { type RoomCall, type RoomOutcome, runRoomTool } from "./room-tools";
import { TOOL_DEFINITIONS } from "./tool-definitions";
import { validateArgs } from "./validate";

const schemaOf = (name: string) => TOOL_DEFINITIONS.find((tool) => tool.name === name)?.inputSchema;

// Animation over MCP (@straye/doc animation.ts, keyframes.ts): set_keyframes, set_animation, list_animation_presets,
// write_html's <style>@keyframes and inline animation, get_screenshot's time and what get_node_info and
// get_computed_styles report, checked in the doc's data.

function setup() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: { userId: "agent:key1" } });
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId, { name: "Board", styles: { width: 400, height: 300 } });
  return { doc, board, pageId };
}

async function run(doc: CanvasDoc, tool: string, args: Record<string, unknown>) {
  const call: RoomCall = {
    tool,
    args,
    file: { id: "file1", name: "Demo" },
    focus: null,
    origin: "https://canvas.test",
  };
  return read(await runRoomTool(doc, call));
}

function read(outcome: RoomOutcome) {
  const body = outcome.result?.content[0];
  const text = body?.type === "text" ? body.text : "";
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text);
  } catch {}
  // biome-ignore lint/suspicious/noExplicitAny: test results are read loosely.
  return { text, json: json as Record<string, any> | null, isError: !!outcome.result?.isError, outcome };
}

describe("list_animation_presets", () => {
  it("lists every preset with its keyframes and timing", async () => {
    const { doc } = setup();
    const { json } = await run(doc, "list_animation_presets", {});
    expect(json?.presets.map((p: { id: string }) => p.id)).toEqual(ANIMATION_PRESETS.map((p) => p.id));
    const flip = json?.presets.find((p: { id: string }) => p.id === "flip3d");
    expect(flip.keyframes).toContain("rotate: y");
    expect(flip.defaults.duration).toBe(900);
  });
});

describe("set_keyframes", () => {
  it("stores sanitized keyframes, renames them with the animations that play them, and deletes them", async () => {
    const { doc, board } = setup();
    const made = await run(doc, "set_keyframes", {
      name: "rise",
      css: "@keyframes rise { from { opacity: 0; translate: 0 20px } to { opacity: 1 } }",
    });
    expect(made.isError).toBe(false);
    expect(made.json).toEqual({ name: "rise", css: "0% { opacity: 0; translate: 0 20px; }\n100% { opacity: 1; }" });
    expect(doc.keyframesMap.get("rise")).toEqual({
      css: "0% { opacity: 0; translate: 0 20px; }\n100% { opacity: 1; }",
    });
    await run(doc, "set_animation", { nodeIds: [board], animations: [{ name: "rise", duration: 400 }] });
    const renamed = await run(doc, "set_keyframes", { name: "rise", rename: "lift" });
    expect(renamed.json).toMatchObject({ name: "lift", renamedFrom: "rise" });
    expect(doc.requireNode(board).animation?.[0]?.name).toBe("lift");
    expect(doc.keyframesMap.has("rise")).toBe(false);
    const deleted = await run(doc, "set_keyframes", { name: "lift", css: null });
    expect(deleted.json).toEqual({ deleted: "lift" });
    expect(doc.keyframes()).toEqual([]);
  });

  it("refuses keyframes that reach outside the file or could leave their block, with why", async () => {
    const { doc } = setup();
    const outside = await run(doc, "set_keyframes", {
      name: "bad",
      css: "from { background: url(https://evil.test/x.png) }",
    });
    expect(outside.isError).toBe(true);
    expect(outside.text).toMatch(/doesn't point at one of this file's assets/);
    const breakout = await run(doc, "set_keyframes", { name: "bad", css: "from { color: red } } body { color: red" });
    expect(breakout.isError).toBe(true);
    const name = await run(doc, "set_keyframes", { name: "none", css: "from { opacity: 0 }" });
    expect(name.text).toMatch(/CSS keyword/);
    expect(doc.keyframes()).toEqual([]);
    const missing = await run(doc, "set_keyframes", { name: "ghost", css: null });
    expect(missing.text).toMatch(/no keyframes named "ghost"/);
  });
});

describe("set_animation", () => {
  it("sets a list, a preset with timing, and removes them", async () => {
    const { doc, board } = setup();
    const [card] = doc.writeHtml('<div style="width: 100px; height: 100px"></div>', { parentId: board }) as [string];
    const list = await run(doc, "set_animation", {
      nodeIds: [card],
      animations: [
        { name: "fade", duration: 300 },
        { name: "pulse", trigger: "hover", posterTime: 200 },
      ],
    });
    expect(list.isError).toBe(false);
    expect(doc.requireNode(card).animation).toEqual([
      { name: "fade", duration: 300, easing: "easeOut", fillMode: "both" },
      {
        name: "pulse",
        duration: 1600,
        easing: "easeInOut",
        iterations: "infinite",
        fillMode: "both",
        trigger: "hover",
        posterTime: 200,
      },
    ]);
    const preset = await run(doc, "set_animation", {
      nodeIds: [card],
      preset: "spin",
      duration: 2000,
      trigger: "inView",
    });
    expect(preset.json?.updates).toEqual([
      {
        nodeId: card,
        animation: [
          {
            name: "spin",
            duration: 2000,
            easing: "linear",
            iterations: "infinite",
            fillMode: "both",
            trigger: "inView",
          },
        ],
      },
    ]);
    await run(doc, "set_animation", { nodeIds: [card], animations: [] });
    expect(doc.requireNode(card).animation).toBeUndefined();
  });

  it("refuses unknown names, bad timing and both a list and a preset", async () => {
    const { doc, board } = setup();
    const unknown = await run(doc, "set_animation", { nodeIds: [board], animations: [{ name: "wobble" }] });
    expect(unknown.text).toMatch(/No keyframes or preset named "wobble"/);
    const timing = await run(doc, "set_animation", { nodeIds: [board], preset: "fade", easing: "bounce" });
    expect(timing.text).toMatch(/easing must be/);
    const both = await run(doc, "set_animation", { nodeIds: [board], preset: "fade", animations: [] });
    expect(both.text).toMatch(/not both/);
    expect(doc.requireNode(board).animation).toBeUndefined();
  });

  it("overrides an instance's layer and keeps the main's off when removed", async () => {
    const { doc, pageId } = setup();
    const [main] = doc.insertSpecs(
      [
        {
          type: "frame",
          name: "Card",
          children: [{ type: "frame", name: "Dot", animation: [{ name: "pulse", duration: 900 }] }],
        },
      ],
      { parentId: null, pageId },
    ) as [string];
    createComponent(doc, [main]);
    const instance = createInstance(doc, main, { parentId: null, pageId }, { left: 500, top: 0 });
    const dot = doc.childIds(instance)[0] as string;
    await run(doc, "set_animation", { nodeIds: [dot], preset: "shake" });
    expect(doc.requireNode(dot).animation?.map((a) => a.name)).toEqual(["shake"]);
    await run(doc, "set_animation", { nodeIds: [dot], animations: null });
    expect(doc.requireNode(dot).animation).toBeUndefined();
    expect(doc.requireNode(doc.childIds(main)[0] as string).animation?.[0]?.name).toBe("pulse");
  });
});

describe("write_html with animation", () => {
  it("imports <style> @keyframes and lifts inline animation into the field", async () => {
    const { doc, board } = setup();
    const html = `<style>
      @keyframes rise { from { opacity: 0; translate: 0 16px } to { opacity: 1; translate: 0 0 } }
      @keyframes sneaky { from { background: url(https://evil.test/a.png) } }
    </style>
    <div layer-name="Card" style="width: 120px; height: 80px; animation: rise 700ms ease-out 100ms both"></div>`;
    const { json, isError } = await run(doc, "write_html", { html, targetNodeId: board });
    expect(isError).toBe(false);
    expect(json?.keyframes).toEqual(["rise"]);
    expect(json?.keyframesSkipped?.[0]?.name).toBe("sneaky");
    expect(doc.keyframes().map((k) => k.name)).toEqual(["rise"]);
    const card = doc.childIds(board)[0] as string;
    expect(doc.requireNode(card).animation).toEqual([
      { name: "rise", duration: 700, delay: 100, easing: "ease-out", fillMode: "both" },
    ]);
    expect(doc.requireNode(card).styles.animation).toBeUndefined();
    // get_node_info and get_computed_styles report it.
    const info = await run(doc, "get_node_info", { nodeId: card });
    expect(info.json?.animation?.[0]?.name).toBe("rise");
    const computed = await run(doc, "get_computed_styles", { nodeIds: [card] });
    const styles = computed.json?.styles?.[card] ?? computed.json?.[card] ?? computed.json;
    expect(JSON.stringify(styles)).toContain('"animationName":"rise"');
    expect(JSON.stringify(styles)).toContain("animations");
  });
});

describe("get_screenshot time", () => {
  it("passes the moment to the render job, and the page script seeks every animation to it", async () => {
    const { doc, board } = setup();
    const shot = await run(doc, "get_screenshot", { nodeId: board, time: 250 });
    expect(shot.outcome.job).toEqual({ kind: "screenshot", nodeId: board, scale: 1, time: 250 });
    const still = await run(doc, "get_screenshot", { nodeId: board });
    expect(still.outcome.job).toEqual({ kind: "screenshot", nodeId: board, scale: 1 });
    expect(animationPageScript(250)).toContain("(document, 250)");
    expect(animationPageScript()).toContain("(document, null)");
    expect(validateArgs(schemaOf("get_screenshot"), { fileId: "f", nodeId: "n", time: 250 })).toEqual([]);
  });

  it("the page script is self-contained: it runs on its own with only the document", () => {
    // Evaluated with no imports in scope, against a stand-in document holding one paused CSS animation.
    const seeks: number[] = [];
    const animation = {
      animationName: "fade",
      effect: {
        target: null,
        getComputedTiming: () => ({ endTime: 500, delay: 0, duration: 500 }),
      },
      pause() {},
      set currentTime(value: number) {
        seeks.push(value);
      },
    };
    const document = { documentElement: {}, getAnimations: () => [animation] };
    const run = new Function("document", `return ${animationPageScript(120)}`);
    expect(run(document)).toBe(1);
    expect(seeks).toEqual([120]);
    expect(freezeAnimations(document as never)).toBe(1);
    expect(seeks).toEqual([120, 500]);
  });
});

describe("animation tools on a paged file", () => {
  function call(tool: string, args: Record<string, unknown>): McpRoomCall {
    return {
      tool,
      args,
      file: { id: "file1", name: "Demo" },
      focus: null,
      origin: "https://canvas.test",
      agent: { keyId: "key1", name: "Agent" },
    };
  }

  it("keeps keyframes on the shell and animates layers on their own pages", async () => {
    const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
    const home = doc.ensurePage();
    const about = doc.createPage("About");
    const a = doc.createArtboard(home, { name: "A", styles: { width: 100, height: 100 } });
    const b = doc.createArtboard(about, { name: "B", styles: { width: 100, height: 100 } });
    const file = FakePagedFile.from(doc);
    const made = read(
      await runPagedCall(file.host(), call("set_keyframes", { name: "glow", css: "50% { opacity: 0.4 }" })),
    );
    expect(made.isError).toBe(false);
    expect(file.shell.ydoc.getMap("keyframes").get("glow")).toEqual({ css: "50% { opacity: 0.4; }" });
    const presets = read(await runPagedCall(file.host(), call("list_animation_presets", {})));
    expect(presets.json?.presets.length).toBe(ANIMATION_PRESETS.length);
    const set = read(
      await runPagedCall(
        file.host(),
        call("set_animation", {
          nodeIds: [a, b],
          animations: [{ name: "glow", duration: 1000, iterations: "infinite" }],
        }),
      ),
    );
    expect(set.isError).toBe(false);
    expect(set.json?.updates.map((u: { nodeId: string }) => u.nodeId)).toEqual([a, b]);
    expect(file.read(home).requireNode(a).animation?.[0]?.name).toBe("glow");
    expect(file.read(about).requireNode(b).animation?.[0]?.name).toBe("glow");
    // write_html on a page puts its keyframes on the shell too.
    const written = read(
      await runPagedCall(
        file.host(),
        call("write_html", {
          targetNodeId: b,
          html: '<style>@keyframes drop { from { translate: 0 -10px } }</style><div style="width: 10px; height: 10px; animation: drop 1s"></div>',
        }),
      ),
    );
    expect(written.isError).toBe(false);
    expect(file.shell.ydoc.getMap("keyframes").get("drop")).toEqual({ css: "0% { translate: 0 -10px; }" });
  });
});

describe("validation", () => {
  it("accepts the documented shapes and refuses what the schema doesn't allow", () => {
    expect(validateArgs(schemaOf("set_keyframes"), { fileId: "f", name: "x", css: null })).toEqual([]);
    expect(
      validateArgs(schemaOf("set_animation"), {
        fileId: "f",
        nodeIds: ["n"],
        animations: [{ name: "fade", iterations: "infinite", trigger: "hover", posterTime: null }],
      }),
    ).toEqual([]);
    expect(validateArgs(schemaOf("set_animation"), { fileId: "f", nodeIds: ["n"], trigger: "click" })).not.toEqual([]);
    expect(
      validateArgs(schemaOf("set_animation"), { fileId: "f", nodeIds: ["n"], animations: [{ duration: 3 }] }),
    ).not.toEqual([]);
    expect(validateArgs(schemaOf("list_animation_presets"), { fileId: "f" })).toEqual([]);
  });
});
