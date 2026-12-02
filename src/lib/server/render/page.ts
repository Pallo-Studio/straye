// The one renderer the MCP tools and server-drawn thumbnails draw with (src/lib/server/mcp/browser.ts), whatever
// browser is behind it:
//   cloudflare  Cloudflare Browser Rendering's REST API (cloudflare.ts), for hosted deployments: CF_ACCOUNT_ID and
//               CF_BROWSER_RENDERING_TOKEN. Every call loads the page afresh, so the page is replayed per call.
//   chromium    a Chromium reached over the DevTools protocol at CHROMIUM_URL (chromium.ts), for self-hosting.
// Pages are handed over as HTML (the render page drawn from the live doc, assets at absolute URLs), never a URL to
// load, so no render route has to be public.

export type Viewport = { width: number; height: number; deviceScaleFactor: number };
export type Clip = { x: number; y: number; width: number; height: number };

export type ScreenshotOptions = {
  type: "png" | "jpeg" | "webp";
  quality?: number;
  clip?: Clip;
  omitBackground?: boolean;
};

export type PdfOptions = { preferCSSPageSize: boolean; printBackground: boolean; timeout: number };

/** A page function and its (JSON) arguments, or an expression, evaluated in the page. */
export type PageScript = string | ((...args: never[]) => unknown);

/**
 * A browser tab holding one render page. `run` changes the page (its result is not needed); `evaluate` reads from it.
 * A REST backend has no live tab: it replays every `run` since `setContent` on each later call, so a read should
 * not change the page.
 */
export interface RenderPage {
  /** Whether this is a live tab (Renderer.live): a script that changes the page runs once, and reads see it. */
  readonly live: boolean;
  setViewport(viewport: Viewport): Promise<void>;
  /** Loads the HTML and waits for the network to go quiet. */
  setContent(html: string): Promise<void>;
  run(script: PageScript, ...args: unknown[]): Promise<void>;
  /**
   * Runs `script` as run does, unless a script under the same `key` already ran since the last setContent. For a
   * large script that stays put once in (the Rive runtime): a REST backend would otherwise carry it once per call.
   */
  runOnce(key: string, script: string): Promise<void>;
  evaluate<T>(script: PageScript, ...args: unknown[]): Promise<T>;
  screenshot(options: ScreenshotOptions): Promise<Uint8Array>;
  pdf(options: PdfOptions): Promise<Uint8Array>;
  close(): Promise<void>;
}

export interface Renderer {
  readonly kind: "cloudflare" | "chromium";
  /**
   * Whether the page stays open between calls. Video export evaluates and screenshots hundreds of frames in one
   * page, which only a live tab can do.
   */
  readonly live: boolean;
  newPage(): Promise<RenderPage>;
  /** Lets go of the browser (a live one stays running for the next call). */
  release(): Promise<void>;
}

/** Which renderer the deployment's env names, or null when neither is set up. */
export type RendererConfig =
  | { kind: "chromium"; url: string }
  | { kind: "cloudflare"; accountId: string; token: string; apiBase: string }
  | null;

export const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";

/**
 * The renderer from env. CHROMIUM_URL wins when both are set: a self-hosted Chromium is next to the deployment, the
 * REST API is a round trip per call.
 */
export function rendererConfig(env: Record<string, string | undefined>): RendererConfig {
  const chromium = env.CHROMIUM_URL?.trim();
  if (chromium) return { kind: "chromium", url: chromium.replace(/\/+$/, "") };
  const accountId = env.CF_ACCOUNT_ID?.trim();
  const token = env.CF_BROWSER_RENDERING_TOKEN?.trim();
  if (accountId && token)
    return {
      kind: "cloudflare",
      accountId,
      token,
      apiBase: env.CF_API_BASE?.trim().replace(/\/+$/, "") || CLOUDFLARE_API,
    };
  return null;
}

/** What the tools say when the deployment has no renderer. */
export const NO_RENDERER =
  "Screenshots and exports need a renderer, and this deployment has none: set CHROMIUM_URL (a Chromium with remote debugging) or CF_ACCOUNT_ID and CF_BROWSER_RENDERING_TOKEN (Cloudflare Browser Rendering) on the Convex deployment.";

/**
 * A bundler that keeps function names wraps functions in a helper, `__name(fn, "name")`, and a minifying one
 * (Convex's) renames that helper to a letter, which differs from chunk to chunk. A page function's source then calls
 * a helper the page doesn't have. These find every name the source could be calling that way: a call on `this` or
 * an identifier with a string, and a call whose first argument is a function.
 */
const WRAPPED_NAME = /(?<![\w$.])([A-Za-z_$][\w$]*)\(\s*(?:this|[A-Za-z_$][\w$]*)\s*,\s*"[^"]*"\s*\)/g;
const WRAPPED_FUNCTION =
  /(?<![\w$.])([A-Za-z_$][\w$]*)\(\s*(?:\/\*[^*]*\*\/\s*)?(?:async\s*)?(?:function\b|\([^()]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/g;
const NOT_HELPERS = new Set(["function", "if", "for", "while", "switch", "catch", "return", "typeof", "await"]);

/**
 * Script that gives the page a no-op keep-names helper under every name `source` may call it by, as a global the
 * page doesn't already have. A name the source declares itself shadows the global, so a false match is harmless.
 */
export function nameShim(source: string): string {
  const names = new Set(["__name"]);
  for (const pattern of [WRAPPED_NAME, WRAPPED_FUNCTION])
    for (const match of source.matchAll(pattern)) if (match[1] && !NOT_HELPERS.has(match[1])) names.add(match[1]);
  return `for (const name of ${JSON.stringify([...names])}) if (!(name in globalThis)) globalThis[name] = (target) => target;`;
}

/** A page script as one expression: a function called with its JSON arguments, with the helper it may need. */
export function expression(script: PageScript, args: unknown[]): string {
  if (typeof script === "string") return script;
  const list = args.map((arg) => (arg === undefined ? "undefined" : JSON.stringify(arg))).join(", ");
  const source = script.toString();
  return `(() => { ${nameShim(source)} return (${source})(${list}); })()`;
}
