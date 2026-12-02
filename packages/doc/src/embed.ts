import type { Styles } from "./types";

// Embeds: a runtime-driven graphic drawn on its own layer in a frame or rectangle, the way a video fill is: a
// <canvas> filling the node's padding box at z-index -1 in its isolated stacking context, over its fills and under
// its children. Layout, clipping and radius stay the node's own CSS. `kind` says which runtime draws it, and each
// kind has fields of its own, so a new kind never needs stored embeds migrated.
//
// Rive (rive.app): an uploaded .riv file, played by @rive-app/canvas on the canvas (src/editor/embeds), with an
// artboard, a state machine (or a plain animation) and starting values for the state machine's inputs. Pictures of
// the node (exports, thumbnails, the MCP render page) show the frame at `posterTime`.
//
// Spline (spline.design): a scene's code export (a .splinecode file at prod.spline.design), fetched once and kept
// with the file's uploads, played by @splinetool/runtime on the canvas with starting values for its variables and a
// camera zoom. Pictures show the scene `posterTime` after it loads.

export const EMBED_KINDS = ["rive", "spline"] as const;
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

/** A Spline variable's value: Spline casts it to the variable's own type (number, boolean or string). */
export type SplineVariableValue = number | boolean | string;

export type SplineEmbed = {
  kind: "spline";
  /** The scene: the .splinecode kept with the file's uploads (convex/lib/assets.ts), or an https URL. */
  scene: string;
  /** The code export it was fetched from (https://prod.spline.design/<id>/scene.splinecode), for Refresh. */
  sourceUrl?: string;
  /** A name for the inspector and layer list. */
  name?: string;
  /** Starting values for the scene's variables, by name. */
  variables?: Record<string, SplineVariableValue>;
  /** The camera zoom (the runtime's setZoom): 1 is the scene's own. */
  zoom?: number;
  /** The moment pictures of the node show, in ms after the scene loads. Absent: SPLINE_POSTER_MS. */
  posterTime?: number;
};

/** Every kind of embed. */
export type Embed = RiveEmbed | SplineEmbed;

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

/** Where pictures of a Spline scene are taken when it names no poster time: a second after it loads. */
export const SPLINE_POSTER_MS = 1000;

/**
 * The largest .splinecode Straye keeps: 25 MB, the cap images already have. A scene carries its own textures, models
 * and sounds, so it can be large, but the public scenes surveyed for this were 3 KB to 2.7 MB, the editor and the
 * render page download and parse the whole file before anything draws, and the Node action that fetches it holds it
 * in memory while it checks it.
 */
export const MAX_SPLINE_BYTES = 25 * 1024 * 1024;

/** The type a kept .splinecode is stored as. It has no registered media type. */
export const SPLINE_TYPE = "application/x-splinecode";

/** The runtime this build plays and renders with, pinned (package.json). */
export const SPLINE_RUNTIME_VERSION = "2.0.190";
/** The React component copied JSX imports. */
export const SPLINE_REACT_VERSION = "4.2.0";
/** Where this app serves the runtime's files, from its own origin (scripts/spline-runtime.ts), never Spline's CDN. */
export const SPLINE_RUNTIME_PATH = `/vendor/spline/${SPLINE_RUNTIME_VERSION}`;
/** The runtime as a classic script there, with its SRI hash (a test checks it against the installed package). */
export const SPLINE_SCRIPT = "spline.js";
export const SPLINE_SCRIPT_INTEGRITY = "sha384-QHTux7+jtZG39msOgYdz+NHfJ9hplgC/h6ndNLbtN0rX9yZVVmdO7ZyC/oirOPX8";
/** The <spline-viewer> copied HTML loads, pinned on Spline's CDN (where Spline publishes it) with its SRI hash. */
export const SPLINE_VIEWER_URL = `https://cdn.spline.design/@splinetool/viewer@${SPLINE_RUNTIME_VERSION}/build/spline-viewer.js`;
export const SPLINE_VIEWER_INTEGRITY = "sha384-jBLfdXKUDtIG0rpcNncH+UGkSQLcREFKwd/P6NKCUwhMYhH/cfd9SQtKumBMUTON";

/** Every event a Spline scene can report (the runtime's SplineEventName). Only ones the scene defines fire. */
export const SPLINE_EVENTS = [
  "mouseDown",
  "mouseUp",
  "mouseHover",
  "keyDown",
  "keyUp",
  "start",
  "lookAt",
  "follow",
  "scroll",
  "collision",
  "rendered",
] as const;
export type SplineEventName = (typeof SPLINE_EVENTS)[number];

/** A link someone pasted or gave, as Spline makes them. Only a code export can be played. */
export type SplineLink =
  | { kind: "code"; url: string }
  | { kind: "viewer" | "editor" | "community" | "hana"; url: string };

/**
 * What kind of Spline link `text` is, or null when it isn't one: a code export
 * (https://prod.spline.design/<id>/scene.splinecode, the only kind the runtime loads), a viewer page
 * (my.spline.design), the editor (app.spline.design/file), a community page, or a 2D Hana export (.hanacode).
 */
export function splineLink(text: string): SplineLink | null {
  const value = text.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host !== "spline.design" && !host.endsWith(".spline.design")) return null;
  if (/\.hanacode$/i.test(url.pathname)) return { kind: "hana", url: value };
  if (host === "prod.spline.design" && /^\/[A-Za-z0-9_-]+\/scene\.splinecode$/.test(url.pathname))
    return { kind: "code", url: `https://prod.spline.design${url.pathname}` };
  if (host === "my.spline.design") return { kind: "viewer", url: value };
  if (host === "community.spline.design" || /^\/community\//.test(url.pathname))
    return { kind: "community", url: value };
  if (host === "app.spline.design") return { kind: "editor", url: value };
  return null;
}

/** What to tell someone who gave a Spline link that can't be played, or null for a code export. */
export function splineLinkProblem(link: SplineLink): string | null {
  const how = "In Spline, choose Export, then Code, and copy the URL that ends in scene.splinecode.";
  switch (link.kind) {
    case "code":
      return null;
    case "viewer":
      return `That's a Spline viewer link (my.spline.design), a web page rather than the scene. ${how}`;
    case "editor":
      return `That's a link to the Spline editor, which only its owner can open. ${how}`;
    case "community":
      return `That's a Spline community page, which has no code export. Remix the scene in Spline, then: ${how}`;
    case "hana":
      return "That's a 2D Hana export (.hanacode), which the Spline runtime doesn't play. Export a 3D scene as Code.";
  }
}

/**
 * Whether bytes are a .splinecode: the runtime's MessagePack, which starts with a record definition (0xd4 0x72) or a
 * map keyed by strings. A web page, JSON or a .spline editor file is refused here, before anything stores it.
 */
export function splineFileProblem(head: Uint8Array): string | null {
  const first = head[0];
  if (first === undefined) return "The Spline scene is empty.";
  if (first === 0x3c) return "That's a web page, not a Spline scene (.splinecode). Copy the code export URL instead.";
  // A map's first key is a short string (0xa0 to 0xbf), after the map's size: a PNG's 0x89 is no map.
  const key = (at: number) => (head[at] ?? 0) >= 0xa0 && (head[at] ?? 0) <= 0xbf;
  const record = first === 0xd4 && head[1] === 0x72;
  const map = (first >= 0x80 && first <= 0x8f && key(1)) || (first === 0xde && key(3)) || (first === 0xdf && key(5));
  if (!record && !map) return "That file isn't a Spline scene (.splinecode).";
  return null;
}

/** The .riv format version the pinned runtime reads. */
const RIVE_MAJOR_VERSION = 7;

/**
 * Whether bytes are a .riv file the pinned runtime can read: the "RIVE" fingerprint, then the format's major version
 * (a varint, 7 today). Anything else is refused on upload, whatever it was sent as.
 */
export function riveFileProblem(head: Uint8Array): string | null {
  if (head.length < 5 || head[0] !== 0x52 || head[1] !== 0x49 || head[2] !== 0x56 || head[3] !== 0x45)
    return "That file isn't a Rive file (.riv). Export the file from the Rive editor as a .riv and use that.";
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
  return kind === "spline" ? normalizeSpline(raw) : normalizeRive(raw);
}

function normalizeRive(raw: Record<string, unknown>): RiveEmbed {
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
  const posterTime = posterMs(raw.posterTime);
  if (posterTime !== undefined) embed.posterTime = posterTime;
  for (const key of ["width", "height"] as const) {
    if (raw[key] === undefined || raw[key] === null) continue;
    const value = finite(raw[key]);
    if (value === undefined || value <= 0 || value > 100_000) throw new Error(`${key} is the artboard's size in px.`);
    embed[key] = Math.round(value * 100) / 100;
  }
  return embed;
}

/** A poster time from anything handed over: ms from 0 to 600000, rounded. */
function posterMs(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const ms = finite(value);
  if (ms === undefined || ms < 0 || ms > 600_000) throw new Error("posterTime is a time in ms, from 0 to 600000.");
  return Math.round(ms);
}

/** Whether a URL can hold a .splinecode: an uploaded one, a code export, or an https link (blob URLs for tests). */
function splineSceneUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("scene is the .splinecode's URL.");
  const url = value.trim().replace(/^https?:\/\/[^/\s]+(?=\/api\/assets\/assets\/)/i, "");
  if (/^\/api\/assets\/assets\/[\w-]+\/[a-f0-9]{24}\.splinecode$/.test(url)) return url;
  if (/^https:\/\/[^\s"'<>]+$/i.test(url)) return url;
  if (/^http:\/\/[^\s"'<>/]+(\/[^\s"'<>]*)?\/assets\/[\w-]+\/[a-f0-9]{24}\.splinecode$/i.test(url)) return url;
  if (/^blob:/i.test(url)) return url;
  throw new Error("scene must be a kept .splinecode's URL or an https URL.");
}

/** Starting variable values: numbers, booleans and strings by name, as Spline's setVariables takes them. */
export function normalizeSplineVariables(input: unknown): Record<string, SplineVariableValue> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error('variables is an object of variable names to values, like {"count":3,"title":"Hi"}.');
  const out: Record<string, SplineVariableValue> = {};
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > 100) throw new Error("An embed keeps up to 100 variable values.");
  for (const [name, raw] of entries) {
    if (!name || name.length > 200) throw new Error("Variable names are the names in the Spline scene.");
    if (raw === null || raw === undefined) continue;
    if (typeof raw === "boolean") out[name] = raw;
    else if (typeof raw === "number") {
      if (!Number.isFinite(raw)) throw new Error(`The variable "${name}" takes a finite number.`);
      out[name] = raw;
    } else if (typeof raw === "string") {
      if (raw.length > 2000) throw new Error(`The variable "${name}" takes up to 2000 characters.`);
      out[name] = raw;
    } else throw new Error(`The variable "${name}" takes a number, true or false, or text.`);
  }
  return out;
}

function normalizeSpline(raw: Record<string, unknown>): SplineEmbed {
  const known = new Set(["kind", "scene", "sourceUrl", "name", "variables", "zoom", "posterTime"]);
  for (const key of Object.keys(raw)) if (!known.has(key)) throw new Error(`A Spline embed has no "${key}".`);
  const embed: SplineEmbed = { kind: "spline", scene: splineSceneUrl(raw.scene) };
  if (raw.sourceUrl !== undefined && raw.sourceUrl !== null && raw.sourceUrl !== "") {
    const link = typeof raw.sourceUrl === "string" ? splineLink(raw.sourceUrl) : null;
    if (link?.kind !== "code")
      throw new Error("sourceUrl is a Spline code export URL, https://prod.spline.design/<id>/scene.splinecode.");
    embed.sourceUrl = link.url;
  }
  if (typeof raw.name === "string" && raw.name.trim()) embed.name = raw.name.trim().slice(0, 120);
  if (raw.variables !== undefined && raw.variables !== null) {
    const variables = normalizeSplineVariables(raw.variables);
    if (Object.keys(variables).length) embed.variables = variables;
  }
  if (raw.zoom !== undefined && raw.zoom !== null) {
    const zoom = finite(raw.zoom);
    if (zoom === undefined || zoom < 0.05 || zoom > 20) throw new Error("zoom is the camera zoom, from 0.05 to 20.");
    if (zoom !== 1) embed.zoom = Math.round(zoom * 1000) / 1000;
  }
  const posterTime = posterMs(raw.posterTime);
  if (posterTime !== undefined) embed.posterTime = posterTime;
  return embed;
}

/** A plain copy, so an embed read from (or written to) the doc never shares objects with the caller. */
export function copyEmbed<T extends Embed>(embed: T): T {
  const copy = { ...embed };
  if (copy.kind === "rive" && copy.inputs) copy.inputs = { ...copy.inputs };
  if (copy.kind === "spline" && copy.variables) copy.variables = { ...copy.variables };
  return copy;
}

/** The stored file an embed plays: a Rive embed's .riv, a Spline embed's .splinecode. */
export function embedAsset(embed: Embed): string {
  return embed.kind === "spline" ? embed.scene : embed.asset;
}

/** Whether a stored value is an embed (a kind this build knows and a file), for reads of the doc and overrides. */
export function isEmbedValue(value: unknown): value is Embed {
  if (!value || typeof value !== "object") return false;
  const embed = value as Partial<RiveEmbed> & Partial<SplineEmbed>;
  if (embed.kind === "rive") return typeof embed.asset === "string";
  if (embed.kind === "spline") return typeof embed.scene === "string";
  return false;
}

/** The moment pictures of the node show, in ms. */
export function embedPosterTime(embed: Embed): number {
  return embed.posterTime ?? (embed.kind === "spline" ? SPLINE_POSTER_MS : RIVE_POSTER_MS);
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

/**
 * A short description for get_computed_styles and the layer list: "player.riv, State Machine 1, 3 inputs", or
 * "Spline scene, 2 variables".
 */
export function describeEmbed(embed: Embed): string {
  if (embed.kind === "spline") {
    const parts = [embed.name ?? "Spline scene"];
    const variables = Object.keys(embed.variables ?? {}).length;
    if (variables) parts.push(variables === 1 ? "1 variable" : `${variables} variables`);
    if (embed.zoom !== undefined) parts.push(`zoom ${embed.zoom}`);
    return parts.join(", ");
  }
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
export function riveJsx(embed: RiveEmbed, indent = "", options: { src?: string; className?: string } = {}): string {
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

// Spline in copied code. JSX draws the scene with @splinetool/react-spline's <Spline>, its starting variables and
// zoom applied in onLoad; HTML draws it with Spline's <spline-viewer> web component, pinned with its SRI hash.

/** The import line copied JSX with Spline embeds needs. */
export const SPLINE_IMPORT = `import Spline from "@splinetool/react-spline"; // @splinetool/react-spline@${SPLINE_REACT_VERSION}`;

/** The URL copied code loads a Spline scene from: its code export, else the kept copy (`src`, made absolute). */
function splineCodeUrl(embed: SplineEmbed, src?: string): string {
  return embed.sourceUrl ?? src ?? embed.scene;
}

/**
 * The embed as a <Spline> element for copied code: the scene, and an onLoad that sets its starting variables and
 * zoom. Strings go in expression attributes, as riveJsx's do.
 */
export function splineJsx(embed: SplineEmbed, indent = "", options: { src?: string; className?: string } = {}): string {
  const props: string[] = [`scene={${JSON.stringify(splineCodeUrl(embed, options.src))}}`];
  const load: string[] = [];
  if (embed.variables && Object.keys(embed.variables).length)
    load.push(`spline.setVariables(${JSON.stringify(embed.variables)});`);
  if (embed.zoom !== undefined) load.push(`spline.setZoom(${embed.zoom});`);
  if (load.length)
    props.push(`onLoad={(spline) => {\n${load.map((line) => `${indent}    ${line}`).join("\n")}\n${indent}  }}`);
  props.push("aria-hidden");
  if (options.className) props.push(`className={${JSON.stringify(options.className)}}`);
  else
    props.push(
      'style={{ position: "absolute", inset: 0, width: "100%", height: "100%", zIndex: -1, borderRadius: "inherit" }}',
    );
  return `${indent}<Spline\n${props.map((prop) => `${indent}  ${prop}`).join("\n")}\n${indent}/>`;
}

/** The element copied HTML draws a Spline embed with, inside its box (html.ts skips it when the HTML is pasted back). */
export function splineHtmlViewer(embed: SplineEmbed, src?: string): string {
  return `<spline-viewer data-spline-viewer url="${escapeAttribute(splineCodeUrl(embed, src))}" aria-hidden="true" style="position: absolute; inset: 0; width: 100%; height: 100%; z-index: -1; border-radius: inherit;"></spline-viewer>`;
}

/** The pinned <spline-viewer> script copied HTML with Spline embeds ends with. */
export function splineHtmlScript(): string {
  return `<script type="module" src="${SPLINE_VIEWER_URL}" integrity="${SPLINE_VIEWER_INTEGRITY}" crossorigin="anonymous"></script>`;
}

/** The embed as a React element for copied code, whatever its kind. */
export function embedJsx(embed: Embed, indent = "", options: { src?: string; className?: string } = {}): string {
  return embed.kind === "spline" ? splineJsx(embed, indent, options) : riveJsx(embed, indent, options);
}

/** The kinds among some embeds, for what their code needs. */
export function embedKinds(embeds: Iterable<Embed | EmbedKind>): Set<EmbedKind> {
  const kinds = new Set<EmbedKind>();
  for (const embed of embeds) kinds.add(typeof embed === "string" ? embed : embed.kind);
  return kinds;
}

/** The import lines copied JSX drawing these kinds of embed needs, one per kind. */
export function embedImports(kinds: Set<EmbedKind>): string {
  return [kinds.has("rive") ? RIVE_IMPORT : "", kinds.has("spline") ? SPLINE_IMPORT : ""].filter(Boolean).join("\n");
}

/** The components copied JSX drawing these kinds of embed defines above its code (Rive's RiveEmbed), or "". */
export function embedHelpers(kinds: Set<EmbedKind>): string {
  return kinds.has("rive") ? RIVE_EMBED_COMPONENT : "";
}

/** The element copied HTML draws an embed on inside its box: Rive's canvas, or a <spline-viewer>. */
export function embedHtmlLayer(embed: Embed, src?: string): string {
  return embed.kind === "spline" ? splineHtmlViewer(embed, src) : RIVE_HTML_CANVAS;
}

/** What copied HTML drawing these kinds of embed ends with: each kind's pinned runtime, once. */
export function embedHtmlScripts(kinds: Set<EmbedKind>): string {
  return [kinds.has("rive") ? riveHtmlScript() : "", kinds.has("spline") ? splineHtmlScript() : ""]
    .filter(Boolean)
    .join("\n");
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
