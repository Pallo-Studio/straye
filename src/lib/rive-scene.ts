import type * as rc from "@rive-app/canvas/rive_advanced.mjs";

// One Rive embed playing (@straye/doc embed.ts), on the low-level runtime: an artboard instance of a decoded file
// with its state machine (or a plain animation), advanced by whoever owns the clock and drawn into a 2D canvas.
// The editor's layers (src/editor/embeds) run one per layer from a shared loop; the server's render page
// (src/lib/server/mcp/embeds.ts) runs the same code, handed over as source through the DevTools protocol, since the
// page may run no script of its own. So every function here is self-contained: no imports at run time and no
// outside names. What another function needs is passed in.

export type SceneEmbed = {
  artboard?: string;
  stateMachine?: string;
  animation?: string;
  fit: string;
  alignment: string;
  inputs?: Record<string, number | boolean>;
};

export type SceneInput = { name: string; type: "number" | "boolean" | "trigger"; value: number | boolean | null };
export type SceneEvent = { name: string; properties: Record<string, unknown> };

export type RiveScene = {
  /** The artboard drawn, its state machine and animation as found (the embed's names, else the first). */
  artboardName: string;
  stateMachine: string | null;
  animation: string | null;
  /** The artboard's own size. */
  width: number;
  height: number;
  inputs(): SceneInput[];
  /** Sets a number or boolean input, or fires a trigger (no value). False when the file has no such input. */
  setInput(name: string, value?: number | boolean): boolean;
  /** Plays `seconds` on and answers the events the state machine reported meanwhile. */
  advance(seconds: number): SceneEvent[];
  /** Draws into a canvas of `width` by `height` device pixels, `ratio` of them per CSS pixel. */
  draw(renderer: rc.WrappedRenderer, width: number, height: number, ratio: number): void;
  /** Changes how the artboard sits in the layer, keeping playback where it is. */
  setLayout(fit: string, alignment: string): void;
  /** A pointer at x, y device pixels on that canvas, for the state machine's listeners. */
  pointer(kind: "down" | "move" | "up" | "exit", x: number, y: number, width: number, height: number): void;
  dispose(): void;
};

/**
 * Builds a scene of `file` for `embed`. Throws with what's wrong when the file has no such artboard, state machine
 * or animation.
 */
export function riveScene(runtime: rc.RiveCanvas, file: rc.File, embed: SceneEmbed): RiveScene {
  let artboard: rc.Artboard | null = null;
  if (embed.artboard) {
    for (let i = 0; i < file.artboardCount(); i++) {
      const candidate = file.artboardByIndex(i);
      if (candidate.name === embed.artboard) {
        artboard = candidate;
        break;
      }
      candidate.delete();
    }
    if (!artboard) throw new Error(`The Rive file has no artboard "${embed.artboard}".`);
  } else artboard = file.defaultArtboard();
  const board = artboard;
  let machine: rc.StateMachineInstance | null = null;
  let animation: rc.LinearAnimationInstance | null = null;
  let machineName: string | null = null;
  let animationName: string | null = null;
  const machineNamed = (name: string) => {
    for (let i = 0; i < board.stateMachineCount(); i++) {
      const found = board.stateMachineByIndex(i);
      if (found.name === name) return found;
    }
    return null;
  };
  const animationNamed = (name: string) => {
    for (let i = 0; i < board.animationCount(); i++) {
      const found = board.animationByIndex(i);
      if (found.name === name) return found;
    }
    return null;
  };
  if (embed.stateMachine) {
    const found = machineNamed(embed.stateMachine);
    if (!found) {
      board.delete();
      throw new Error(`The artboard "${board.name}" has no state machine "${embed.stateMachine}".`);
    }
    machine = new runtime.StateMachineInstance(found, board);
    machineName = found.name;
  } else if (embed.animation) {
    const found = animationNamed(embed.animation);
    if (!found) {
      board.delete();
      throw new Error(`The artboard "${board.name}" has no animation "${embed.animation}".`);
    }
    animation = new runtime.LinearAnimationInstance(found, board);
    animationName = found.name;
  } else if (board.stateMachineCount() > 0) {
    const found = board.stateMachineByIndex(0);
    machine = new runtime.StateMachineInstance(found, board);
    machineName = found.name;
  } else if (board.animationCount() > 0) {
    const found = board.animationByIndex(0);
    animation = new runtime.LinearAnimationInstance(found, board);
    animationName = found.name;
  }

  const kindOf = (input: rc.SMIInput): SceneInput["type"] =>
    input.type === runtime.SMIInput.bool ? "boolean" : input.type === runtime.SMIInput.number ? "number" : "trigger";
  const inputNamed = (name: string) => {
    if (!machine) return null;
    for (let i = 0; i < machine.inputCount(); i++) {
      const input = machine.input(i);
      if (input.name === name) return input;
    }
    return null;
  };
  const setInput = (name: string, value?: number | boolean) => {
    const input = inputNamed(name);
    if (!input) return false;
    const kind = kindOf(input);
    if (kind === "trigger") input.asTrigger().fire();
    else if (value === undefined) return false;
    else if (kind === "boolean") input.asBool().value = !!value;
    else input.asNumber().value = Number(value);
    return true;
  };
  for (const [name, value] of Object.entries(embed.inputs ?? {})) {
    const input = inputNamed(name);
    if (input && kindOf(input) !== "trigger") setInput(name, value);
  }

  const bounds = board.bounds;
  const box = (width: number, height: number) => ({ minX: 0, minY: 0, maxX: width, maxY: height });
  let fit = embed.fit;
  let alignment = embed.alignment;
  const fitOf = () => (runtime.Fit as unknown as Record<string, rc.Fit>)[fit] ?? runtime.Fit.contain;
  const alignmentOf = () =>
    (runtime.Alignment as unknown as Record<string, rc.Alignment>)[alignment] ?? runtime.Alignment.center;
  // The layout fit sizes the artboard to the layer, in CSS pixels.
  const layout = (width: number, height: number, ratio: number) => {
    if (fit !== "layout") return;
    const w = width / ratio;
    const h = height / ratio;
    if (board.width !== w) board.width = w;
    if (board.height !== h) board.height = h;
  };

  return {
    artboardName: board.name,
    stateMachine: machineName,
    animation: animationName,
    width: bounds.maxX - bounds.minX,
    height: bounds.maxY - bounds.minY,
    inputs() {
      const out: SceneInput[] = [];
      if (!machine) return out;
      for (let i = 0; i < machine.inputCount(); i++) {
        const input = machine.input(i);
        const type = kindOf(input);
        out.push({
          name: input.name,
          type,
          value:
            type === "trigger" ? null : type === "boolean" ? !!input.asBool().value : Number(input.asNumber().value),
        });
      }
      return out;
    },
    setInput,
    advance(seconds: number) {
      const events: SceneEvent[] = [];
      if (machine) {
        machine.advanceAndApply(seconds);
        for (let i = 0; i < machine.reportedEventCount(); i++) {
          const event = machine.reportedEventAt(i);
          if (event) events.push({ name: event.name, properties: { ...(event.properties ?? {}) } });
        }
      } else if (animation) {
        animation.advance(seconds);
        animation.apply(1);
        board.advance(seconds);
      } else board.advance(seconds);
      return events;
    },
    draw(renderer, width, height, ratio) {
      layout(width, height, ratio);
      renderer.clear();
      renderer.save();
      renderer.align(fitOf(), alignmentOf(), box(width, height), board.bounds, ratio);
      board.draw(renderer);
      renderer.restore();
      (renderer as { flush?: () => void }).flush?.();
    },
    setLayout(nextFit, nextAlignment) {
      fit = nextFit;
      alignment = nextAlignment;
    },
    pointer(kind, x, y, width, height) {
      if (!machine) return;
      const forward = runtime.computeAlignment(fitOf(), alignmentOf(), box(width, height), board.bounds);
      const inverse = new runtime.Mat2D();
      forward.invert(inverse);
      const point = new runtime.Vec2D(x, y);
      const local = runtime.mapXY(inverse, point);
      const lx = local.x();
      const ly = local.y();
      for (const item of [forward, inverse, point, local]) item.delete();
      if (kind === "down") machine.pointerDown(lx, ly, 0);
      else if (kind === "move") machine.pointerMove(lx, ly, 0);
      else if (kind === "up") machine.pointerUp(lx, ly, 0);
      else machine.pointerExit(lx, ly, 0);
    },
    dispose() {
      machine?.delete();
      animation?.delete();
      board.delete();
    },
  };
}

/**
 * Draws `embed` as it is `ms` into play onto `canvas` (sized here: `width` by `height` CSS pixels at `ratio`): a
 * fresh scene with its starting inputs, stepped at 60 frames a second, so the same moment always gives the same
 * picture. `makeScene` is riveScene (passed in, as the page gets it as source). Answers the canvas.
 */
export function riveStill(
  runtime: rc.RiveCanvas,
  file: rc.File,
  embed: SceneEmbed,
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  ratio: number,
  ms: number,
  makeScene: typeof riveScene,
): HTMLCanvasElement {
  canvas.width = Math.max(1, Math.round(width * ratio));
  canvas.height = Math.max(1, Math.round(height * ratio));
  const scene = makeScene(runtime, file, embed);
  const renderer = runtime.makeRenderer(canvas);
  try {
    // The first advance applies the starting state; then the clock runs on to the moment asked for.
    scene.advance(0);
    const step = 1 / 60;
    let left = Math.max(0, ms) / 1000;
    while (left > 1e-9) {
      const dt = Math.min(step, left);
      scene.advance(dt);
      left -= dt;
    }
    scene.draw(renderer, canvas.width, canvas.height, ratio);
    runtime.resolveAnimationFrame();
  } finally {
    (renderer as { delete?: () => void }).delete?.();
    scene.dispose();
  }
  return canvas;
}

/** What a file holds: its artboards, each with its size, animations and state machines and their inputs. */
export type RiveContents = {
  artboards: {
    name: string;
    width: number;
    height: number;
    animations: string[];
    stateMachines: { name: string; inputs: SceneInput[] }[];
  }[];
};

/** Lists a file's artboards, animations, state machines and inputs (with their starting values). */
export function riveContents(runtime: rc.RiveCanvas, file: rc.File): RiveContents {
  const artboards: RiveContents["artboards"] = [];
  for (let a = 0; a < file.artboardCount(); a++) {
    const artboard = file.artboardByIndex(a);
    const animations: string[] = [];
    for (let i = 0; i < artboard.animationCount(); i++) animations.push(artboard.animationByIndex(i).name);
    const stateMachines: RiveContents["artboards"][number]["stateMachines"] = [];
    for (let s = 0; s < artboard.stateMachineCount(); s++) {
      const definition = artboard.stateMachineByIndex(s);
      const machine = new runtime.StateMachineInstance(definition, artboard);
      const inputs: SceneInput[] = [];
      for (let i = 0; i < machine.inputCount(); i++) {
        const input = machine.input(i);
        const type =
          input.type === runtime.SMIInput.bool
            ? "boolean"
            : input.type === runtime.SMIInput.number
              ? "number"
              : "trigger";
        inputs.push({
          name: input.name,
          type,
          value:
            type === "trigger" ? null : type === "boolean" ? !!input.asBool().value : Number(input.asNumber().value),
        });
      }
      machine.delete();
      stateMachines.push({ name: definition.name, inputs });
    }
    const bounds = artboard.bounds;
    artboards.push({
      name: artboard.name,
      width: bounds.maxX - bounds.minX,
      height: bounds.maxY - bounds.minY,
      animations,
      stateMachines,
    });
    artboard.delete();
  }
  return { artboards };
}
