import type { Styles } from "./types";

// Embeds: a runtime-driven graphic drawn on its own layer in a frame or rectangle, the way a video fill is: a
// <canvas> filling the node's padding box at z-index -1 in its isolated stacking context, over its fills and under
// its children. Layout, clipping and radius stay the node's own CSS. `kind` says which runtime draws it; Rive is the
// only one today, and another kind joins the union with fields of its own, so stored embeds never need migrating.
//
// Rive (rive.app): an uploaded .riv file, played by @rive-app/canvas on the canvas (src/editor/embeds), with an
// artboard, a state machine (or a plain animation) and starting values for the state machine's inputs. Pictures of
// the node (exports, thumbnails, the MCP render page) show the frame at `posterTime`.

export const EMBED_KINDS = ["rive"] as const;
export type EmbedKind = (typeof EMBED_KINDS)[number];

/** How the artboard sits in the layer: the runtime's Fit values. */
export const RIVE_FITS = ["contain", "cover", "fill", "fitWidth", "fitHeight", "none", "scaleDown", "layout"] as const;
export type RiveFit = (typeof RIVE_FITS)[number];

export const RIVE_ALIGNMENTS = [
  "center",
  "topLeft",
  "topCenter",
  "topRight",
  "centerLeft",
  "centerRight",
  "bottomLeft",
  "bottomCenter",
  "bottomRight",
] as const;
export type RiveAlignment = (typeof RIVE_ALIGNMENTS)[number];

/** A state machine input's starting value: a number or boolean input's. Triggers have none; they are fired. */
export type EmbedInputValue = number | boolean;

export type RiveEmbed = {
  kind: "rive";
  /** The .riv file: an upload's asset URL (convex/lib/assets.ts), or an https URL. */
  asset: string;
  /** The uploaded file's name, shown in the inspector. */
  name?: string;
  /** The artboard to draw. Absent: the file's first. */
  artboard?: string;
  /** The state machine to play. Absent: the artboard's first, else its first animation. */
  stateMachine?: string;
  /** A plain animation to play instead, for files without a state machine. */
  animation?: string;
  fit: RiveFit;
  alignment: RiveAlignment;
  /** Starting values for the state machine's number and boolean inputs, by input name. */
  inputs?: Record<string, EmbedInputValue>;
  /** The moment pictures of the node show, in ms of play. Absent: RIVE_POSTER_MS. */
  posterTime?: number;
  /** The artboard's own size, read when it was placed, for sizing the frame it goes in. */
  width?: number;
  height?: number;
};

/** Every kind of embed. Spline joins as { kind: "spline", ... }. */
export type Embed = RiveEmbed;

export const RIVE_DEFAULTS: Pick<RiveEmbed, "fit" | "alignment"> = { fit: "contain", alignment: "center" };

/** Where pictures of a Rive embed are taken when it names no poster time: a second in, past most intros. */
export const RIVE_POSTER_MS = 1000;

/** The largest .riv an upload takes. */
export const MAX_RIVE_BYTES = 20 * 1024 * 1024;

/** The type uploads of .riv files are sent and stored as. .riv has no registered media type. */
export const RIVE_TYPE = "application/x-rive";

/** The runtime this build plays, exports and renders with, pinned (package.json). */
export const RIVE_RUNTIME_VERSION = "2.54.0";
/** The React runtime copied JSX imports, the release built on RIVE_RUNTIME_VERSION. */
export const RIVE_REACT_VERSION = "4.41.0";
/** Where this app serves the runtime's own files, from its own origin (vite.config.ts), never a CDN. */
export const RIVE_RUNTIME_PATH = `/vendor/rive/${RIVE_RUNTIME_VERSION}`;
/** The runtime script copied HTML loads, pinned, with its integrity hash (checked against the package in tests). */
export const RIVE_SCRIPT_URL = `https://cdn.jsdelivr.net/npm/@rive-app/canvas@${RIVE_RUNTIME_VERSION}/rive.js`;
export const RIVE_SCRIPT_INTEGRITY = "sha384-vIfFQFGMC3SzOeAXj4qIEYKRtNlUDUcb1v/M+UV6rNtyqZnUtmEPkeNbbI70l9mE";

/** The .riv format version the pinned runtime reads. */
const RIVE_MAJOR_VERSION = 7;

/**
 * Whether bytes are a .riv file the pinned runtime can read: the "RIVE" fingerprint, then the format's major version
 * (a varint, 7 today). Anything else is refused on upload, whatever it was sent as.
 */
export function riveFileProblem(head: Uint8Array): string | null {
  if (head.length < 5 || head[0] !== 0x52 || head[1] !== 0x49 || head[2] !== 0x56 || head[3] !== 0x45)
    return "That file isn't a Rive file (.riv).";
  if (head[4] !== RIVE_MAJOR_VERSION)
    return `That .riv is format version ${head[4]}; Straye plays version ${RIVE_MAJOR_VERSION}. Export it again from the Rive editor.`;
  return null;
}

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value)
    ? value
    : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))
      ? Number(value)
      : undefined;

/** A name the runtime looks up (an artboard, state machine, animation or input): trimmed text, not too long. */
function runtimeName(value: unknown, what: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > 200) throw new Error(`${what} is a name from the Rive file.`);
  return value;
}

/** Whether a URL can hold a .riv: an uploaded asset, or an https link (blob URLs for agents' tests). */
function riveUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("asset is the .riv file's URL.");
  // An upload's full address (get_computed_styles and copied code give the app's origin) goes back to its path.
  const url = value.trim().replace(/^https?:\/\/[^/\s]+(?=\/api\/assets\/assets\/)/i, "");
  if (/^\/api\/assets\/assets\/[\w-]+\/[a-f0-9]{24}\.riv$/.test(url)) return url;
  if (/^https:\/\/[^\s"'<>]+$/i.test(url)) return url;
  // An upload's asset URL (convex/lib/assets.ts), which is plain http on a local deployment.
  if (/^http:\/\/[^\s"'<>/]+(\/[^\s"'<>]*)?\/assets\/[\w-]+\/[a-f0-9]{24}\.riv$/i.test(url)) return url;
  if (/^blob:/i.test(url)) return url;
  throw new Error("asset must be an uploaded .riv file's URL or an https URL.");
}

/** Starting input values: numbers and booleans by name ("true" and "false" read as booleans). */
export function normalizeEmbedInputs(input: unknown): Record<string, EmbedInputValue> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error('inputs is an object of input names to values, like {"level":3,"isOn":true}.');
  const out: Record<string, EmbedInputValue> = {};
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > 100) throw new Error("An embed keeps up to 100 input values.");
  for (const [name, raw] of entries) {
    if (!name || name.length > 200) throw new Error("Input names are the names in the Rive file.");
    if (raw === null || raw === undefined) continue;
    if (typeof raw === "boolean" || raw === "true" || raw === "false") out[name] = raw === true || raw === "true";
    else {
      const number = finite(raw);
      if (number === undefined) throw new Error(`The input "${name}" takes a number or true or false.`);
      out[name] = number;
    }
  }
  return out;
}

/**
 * An embed from anything an agent, a paste or the doc hands over, with defaults filled in. Throws with what to fix:
 * an unknown kind or key, a fit or alignment the runtime doesn't have, an input value that isn't a number or boolean.
 */
export function normalizeEmbed(input: unknown): Embed {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error('An embed is an object like {"kind":"rive","asset":"https://.../file.riv"}.');
  const raw = input as Record<string, unknown>;
  const kind = raw.kind ?? "rive";
  if (!EMBED_KINDS.includes(kind as EmbedKind)) throw new Error(`kind is one of ${EMBED_KINDS.join(", ")}.`);
  const known = new Set([
    "kind",
    "asset",
    "name",
    "artboard",
    "stateMachine",
    "animation",
    "fit",
    "alignment",
    "inputs",
    "posterTime",
    "width",
    "height",
  ]);
  for (const key of Object.keys(raw)) if (!known.has(key)) throw new Error(`A Rive embed has no "${key}".`);
  const embed: RiveEmbed = { kind: "rive", asset: riveUrl(raw.asset), ...RIVE_DEFAULTS };
  if (typeof raw.name === "string" && raw.name.trim()) embed.name = raw.name.trim().slice(0, 120);
  const artboard = runtimeName(raw.artboard, "artboard");
  if (artboard !== undefined) embed.artboard = artboard;
  const stateMachine = runtimeName(raw.stateMachine, "stateMachine");
  if (stateMachine !== undefined) embed.stateMachine = stateMachine;
  const animation = runtimeName(raw.animation, "animation");
  if (animation !== undefined) embed.animation = animation;
  if (embed.stateMachine && embed.animation)
    throw new Error("An embed plays a stateMachine or an animation, not both.");
  if (raw.fit !== undefined) {
    if (!RIVE_FITS.includes(raw.fit as RiveFit)) throw new Error(`fit is one of ${RIVE_FITS.join(", ")}.`);
    embed.fit = raw.fit as RiveFit;
  }
  if (raw.alignment !== undefined) {
    if (!RIVE_ALIGNMENTS.includes(raw.alignment as RiveAlignment))
      throw new Error(`alignment is one of ${RIVE_ALIGNMENTS.join(", ")}.`);
    embed.alignment = raw.alignment as RiveAlignment;
  }
  if (raw.inputs !== undefined && raw.inputs !== null) {
    const inputs = normalizeEmbedInputs(raw.inputs);
    if (Object.keys(inputs).length) embed.inputs = inputs;
  }
  if (raw.posterTime !== undefined && raw.posterTime !== null) {
    const ms = finite(raw.posterTime);
    if (ms === undefined || ms < 0 || ms > 600_000) throw new Error("posterTime is a time in ms, from 0 to 600000.");
    embed.posterTime = Math.round(ms);
  }
  for (const key of ["width", "height"] as const) {
    if (raw[key] === undefined || raw[key] === null) continue;
    const value = finite(raw[key]);
    if (value === undefined || value <= 0 || value > 100_000) throw new Error(`${key} is the artboard's size in px.`);
    embed[key] = Math.round(value * 100) / 100;
  }
  return embed;
}

/** A plain copy, so an embed read from (or written to) the doc never shares objects with the caller. */
export function copyEmbed(embed: Embed): Embed {
  const copy: Embed = { ...embed };
  if (embed.inputs) copy.inputs = { ...embed.inputs };
  return copy;
}

/** Whether a stored value is an embed (a kind this build knows and a file), for reads of the doc and overrides. */
export function isEmbedValue(value: unknown): value is Embed {
  return (
    !!value &&
    typeof value === "object" &&
    EMBED_KINDS.includes((value as Embed).kind) &&
    typeof (value as Embed).asset === "string"
  );
}

/** The moment pictures of the node show, in ms. */
export function embedPosterTime(embed: Embed): number {
  return embed.posterTime ?? RIVE_POSTER_MS;
}

/** The layer an embed draws on: the node's padding box, under its children, rounded with it. */
export function embedLayerStyle(): Styles {
  return {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    zIndex: "-1",
    borderRadius: "inherit",
    pointerEvents: "none",
    display: "block",
  };
}

/** A short description for get_computed_styles and the layer list: "player.riv, State Machine 1, 3 inputs". */
export function describeEmbed(embed: Embed): string {
  const parts = [embed.name ?? "Rive"];
  if (embed.artboard) parts.push(embed.artboard);
  if (embed.stateMachine) parts.push(embed.stateMachine);
  else if (embed.animation) parts.push(embed.animation);
  const inputs = Object.keys(embed.inputs ?? {}).length;
  if (inputs) parts.push(inputs === 1 ? "1 input" : `${inputs} inputs`);
  return parts.join(", ");
}

/** The runtime's enum member for one of its string values: "fitWidth" is Fit.FitWidth. */
const member = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/**
 * The embed as a React element for copied code: a RiveEmbed (RIVE_EMBED_COMPONENT, written once above the code) with
 * the file, artboard, state machine, layout and starting inputs. `src` is as given (callers make asset paths absolute).
 */
export function riveJsx(embed: Embed, indent = "", options: { src?: string; className?: string } = {}): string {
  // Strings go in expression attributes: a JSX string attribute has no escapes, so a quote or backslash in a name
  // would end it early or change it.
  const props: string[] = [`src={${JSON.stringify(options.src ?? embed.asset)}}`];
  if (embed.artboard) props.push(`artboard={${JSON.stringify(embed.artboard)}}`);
  if (embed.stateMachine) props.push(`stateMachine={${JSON.stringify(embed.stateMachine)}}`);
  if (embed.animation) props.push(`animation={${JSON.stringify(embed.animation)}}`);
  props.push(`fit={Fit.${member(embed.fit)}}`, `alignment={Alignment.${member(embed.alignment)}}`);
  if (embed.inputs && Object.keys(embed.inputs).length) props.push(`inputs={${JSON.stringify(embed.inputs)}}`);
  if (options.className) props.push(`className={${JSON.stringify(options.className)}}`);
  return `${indent}<RiveEmbed\n${props.map((prop) => `${indent}  ${prop}`).join("\n")}\n${indent}/>`;
}

/** The import line copied JSX with Rive embeds needs. */
export const RIVE_IMPORT = `import { Alignment, Fit, Layout, useRive } from "@rive-app/react-canvas"; // @rive-app/react-canvas@${RIVE_REACT_VERSION}`;

/**
 * The component copied JSX draws Rive embeds with: useRive with the file, artboard and state machine, the starting
 * inputs set as the file loads, on a canvas filling the box behind its content as on the canvas.
 */
export const RIVE_EMBED_COMPONENT = `function RiveEmbed({ src, artboard, stateMachine, animation, fit, alignment, inputs = {}, className }) {
  const { RiveComponent } = useRive({
    src,
    artboard,
    stateMachines: stateMachine,
    animations: animation,
    autoplay: true,
    layout: new Layout({ fit, alignment }),
    onRiveReady: (rive) => {
      for (const input of (stateMachine && rive.stateMachineInputs(stateMachine)) || [])
        if (input.name in inputs) input.value = inputs[input.name];
    },
  });
  return (
    <RiveComponent
      aria-hidden
      className={className}
      style={className ? undefined : { position: "absolute", inset: 0, width: "100%", height: "100%", zIndex: -1, borderRadius: "inherit" }}
    />
  );
}`;

/** The Tailwind classes the copied RiveEmbed takes. */
export function embedTailwindClasses(): string {
  return "absolute inset-0 -z-10 size-full rounded-[inherit]";
}

/** The canvas copied HTML draws a Rive embed on, inside its box (html.ts skips it when the HTML is pasted back). */
export const RIVE_HTML_CANVAS =
  '<canvas data-rive-canvas aria-hidden="true" style="position: absolute; inset: 0; width: 100%; height: 100%; z-index: -1; border-radius: inherit;"></canvas>';

/**
 * What copied HTML with Rive embeds ends with: the pinned runtime and a script that plays each box's data-rive
 * (the embed as JSON) on its canvas, with its starting inputs.
 */
export function riveHtmlScript(): string {
  return `<script src="${RIVE_SCRIPT_URL}" integrity="${RIVE_SCRIPT_INTEGRITY}" crossorigin="anonymous"></script>
<script>
  rive.RuntimeLoader.setWasmUrl("https://cdn.jsdelivr.net/npm/@rive-app/canvas@${RIVE_RUNTIME_VERSION}/rive.wasm");
  document.querySelectorAll("[data-rive]").forEach((box) => {
    const embed = JSON.parse(box.getAttribute("data-rive"));
    const canvas = box.matches("canvas") ? box : box.querySelector(":scope > canvas[data-rive-canvas]");
    if (!canvas) return;
    const player = new rive.Rive({
      src: embed.asset,
      canvas,
      artboard: embed.artboard,
      stateMachines: embed.stateMachine,
      animations: embed.animation,
      autoplay: true,
      layout: new rive.Layout({ fit: embed.fit, alignment: embed.alignment }),
      onLoad: () => {
        player.resizeDrawingSurfaceToCanvas();
        const inputs = embed.inputs || {};
        for (const input of (embed.stateMachine && player.stateMachineInputs(embed.stateMachine)) || [])
          if (input.name in inputs) input.value = inputs[input.name];
      },
    });
  });
</script>`;
}
