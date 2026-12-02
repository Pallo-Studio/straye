import { type Clip, expression, type PageScript, type Renderer, type RenderPage, type Viewport } from "./page";

// The hosted renderer: Cloudflare Browser Rendering's REST API (quick actions), POST
// <api>/accounts/<CF_ACCOUNT_ID>/browser-rendering/<action> with `Authorization: Bearer <CF_BROWSER_RENDERING_TOKEN>`.
// There is no tab to keep between calls, so a page here is a recipe: its HTML, its viewport and the scripts run on it
// so far. Every call sends the HTML with one script (addScriptTag) that replays those scripts in order, waits for
// fonts and images, and marks the page done; the call waits for that mark (waitForSelector) before it acts:
//   content     reads a value: the script writes it into the mark, and the HTML that comes back carries it
//   screenshot  a picture, with the viewport and clip asked for
//   pdf         prints the page
// Transient failures (429 rate limits, 5xx) are retried by the caller's transport (convex/render.ts, with the action
// retrier); anything else is the answer.

export type CloudflareAction = "content" | "screenshot" | "pdf";
export type CloudflareConfig = { accountId: string; token: string; apiBase: string };

export type CloudflareCall = { action: CloudflareAction; body: Record<string, unknown> };
export type CloudflareAnswer =
  | { ok: true; bytes: Uint8Array; contentType: string }
  | { ok: false; status: number; error: string; transient: boolean; retryAfterMs?: number };
/** Sends one call, retrying transient failures as it sees fit. */
export type CloudflareTransport = (call: CloudflareCall) => Promise<CloudflareAnswer>;

/** The id of the element that says the page is ready, and carries what a read found. */
export const DONE_ID = "__straye_done";
/** How long a call waits for the page's scripts (Browser Rendering allows up to 120 s). */
const READY_TIMEOUT_MS = 30_000;
/** How long the HTML may take to load (the API allows up to 60 s). */
const GOTO_TIMEOUT_MS = 30_000;

export function cloudflareUrl(config: CloudflareConfig, action: CloudflareAction): string {
  return `${config.apiBase}/accounts/${encodeURIComponent(config.accountId)}/browser-rendering/${action}`;
}

/** One request, as is: no retries. 429 and 5xx come back marked transient, with Retry-After when it was sent. */
export async function sendCloudflare(
  config: CloudflareConfig,
  call: CloudflareCall,
  fetcher: typeof fetch = fetch,
): Promise<CloudflareAnswer> {
  let response: Response;
  try {
    response = await fetcher(cloudflareUrl(config, call.action), {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(call.body),
    });
  } catch (error) {
    return { ok: false, status: 0, error: error instanceof Error ? error.message : String(error), transient: true };
  }
  const contentType = response.headers.get("Content-Type")?.split(";")[0]?.trim() ?? "";
  if (response.ok && !(call.action !== "content" && contentType === "application/json")) {
    return { ok: true, bytes: new Uint8Array(await response.arrayBuffer()), contentType };
  }
  const text = await response.text().catch(() => "");
  let error = text.slice(0, 300) || `HTTP ${response.status}`;
  try {
    const body = JSON.parse(text) as { errors?: { message?: string }[] };
    const message = body.errors
      ?.map((entry) => entry.message)
      .filter(Boolean)
      .join("; ");
    if (message) error = message;
  } catch {
    // Not JSON: the text is the error.
  }
  const status = response.ok ? 502 : response.status;
  const retryAfter = Number(response.headers.get("Retry-After"));
  return {
    ok: false,
    status,
    error: `Browser Rendering answered ${status}: ${error}`,
    transient: status === 429 || status >= 500,
    ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterMs: retryAfter * 1000 } : {}),
  };
}

/**
 * The script every call adds: the page's scripts in order, then fonts and images (up to 5 s for images), then the
 * read, if any, whose JSON goes in the done mark's data-out (URI-encoded, so it survives as an attribute).
 */
export function pageProgram(steps: string[], read?: string): string {
  const body = steps.map((step) => `await (${step});`).join("\n    ");
  return `(async () => {
  const mark = document.createElement("div");
  mark.id = ${JSON.stringify(DONE_ID)};
  mark.style.display = "none";
  try {
    ${body}
    await document.fonts.ready;
    const pending = Array.from(document.images).filter((image) => !image.complete);
    await Promise.race([
      Promise.all(pending.map((image) => new Promise((resolve) => { image.addEventListener("load", resolve, { once: true }); image.addEventListener("error", resolve, { once: true }); }))),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    ${read ? `const value = await (${read}); mark.setAttribute("data-out", encodeURIComponent(JSON.stringify(value === undefined ? null : value)));` : ""}
  } catch (error) {
    mark.setAttribute("data-error", encodeURIComponent(String((error && error.message) || error)));
  }
  document.body.appendChild(mark);
})();`;
}

/** What a read found, from the HTML the content action handed back. */
export function readMark(html: string): unknown {
  const tag = new RegExp(`<div[^>]*id="${DONE_ID}"[^>]*>`).exec(html)?.[0];
  if (!tag) throw new Error("the page never finished loading");
  const error = /data-error="([^"]*)"/.exec(tag)?.[1];
  if (error !== undefined) throw new Error(decodeURIComponent(error));
  const out = /data-out="([^"]*)"/.exec(tag)?.[1];
  if (out === undefined) throw new Error("the page read nothing");
  return JSON.parse(decodeURIComponent(out.replace(/&amp;/g, "&")));
}

const DEFAULT_VIEWPORT: Viewport = { width: 1600, height: 1200, deviceScaleFactor: 1 };

class CloudflarePage implements RenderPage {
  readonly live = false;
  private html = "<!doctype html><html><body></body></html>";
  private viewport: Viewport = DEFAULT_VIEWPORT;
  private steps: string[] = [];
  private once = new Set<string>();

  constructor(private readonly send: CloudflareTransport) {}

  async setViewport(viewport: Viewport) {
    this.viewport = viewport;
  }

  async setContent(html: string) {
    this.html = html;
    this.steps = [];
    this.once.clear();
  }

  async run(script: PageScript, ...args: unknown[]) {
    this.steps.push(expression(script, args));
  }

  async runOnce(key: string, script: string) {
    if (this.once.has(key)) return;
    this.once.add(key);
    await this.run(script);
  }

  async evaluate<T>(script: PageScript, ...args: unknown[]): Promise<T> {
    const answer = await this.call("content", {}, expression(script, args));
    // The content action answers JSON: { success, result: "<html>" }.
    const body = JSON.parse(new TextDecoder().decode(answer)) as { success?: boolean; result?: string };
    if (!body.success || typeof body.result !== "string") throw new Error("Browser Rendering read nothing back");
    return readMark(body.result) as T;
  }

  async screenshot(options: {
    type: "png" | "jpeg" | "webp";
    quality?: number;
    clip?: Clip;
    omitBackground?: boolean;
  }) {
    return this.call("screenshot", {
      screenshotOptions: {
        type: options.type,
        ...(options.type !== "png" && options.quality !== undefined ? { quality: options.quality } : {}),
        ...(options.clip ? { clip: options.clip, captureBeyondViewport: true } : {}),
        ...(options.omitBackground ? { omitBackground: true } : {}),
      },
    });
  }

  async pdf(options: { preferCSSPageSize: boolean; printBackground: boolean; timeout: number }) {
    return this.call("pdf", {
      pdfOptions: {
        preferCSSPageSize: options.preferCSSPageSize,
        printBackground: options.printBackground,
        timeout: options.timeout,
      },
    });
  }

  async close() {}

  /** The request body for one action on this page, as Browser Rendering takes it. */
  request(action: CloudflareAction, extra: Record<string, unknown>, read?: string): CloudflareCall {
    return {
      action,
      body: {
        html: this.html,
        viewport: this.viewport,
        gotoOptions: { waitUntil: "networkidle0", timeout: GOTO_TIMEOUT_MS },
        addScriptTag: [{ content: pageProgram(this.steps, read) }],
        waitForSelector: { selector: `#${DONE_ID}`, timeout: READY_TIMEOUT_MS },
        ...extra,
      },
    };
  }

  private async call(action: CloudflareAction, extra: Record<string, unknown>, read?: string) {
    const answer = await this.send(this.request(action, extra, read));
    if (!answer.ok) throw new Error(answer.error);
    return answer.bytes;
  }
}

export function cloudflareRenderer(send: CloudflareTransport): Renderer {
  return {
    kind: "cloudflare",
    live: false,
    newPage: async () => new CloudflarePage(send),
    release: async () => {},
  };
}
