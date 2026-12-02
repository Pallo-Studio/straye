import { lookup } from "node:dns/promises";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { mayLoad, onTrustedHost, RENDER_URL, renderCsp, trustedHosts } from "./network";
import {
  expression,
  type PageScript,
  type PdfOptions,
  type Renderer,
  type RenderPage,
  type ScreenshotOptions,
} from "./page";

// The self-hosted renderer: a Chromium with remote debugging at CHROMIUM_URL (http://chromium:9222, say), reached
// over the DevTools protocol with puppeteer-core from a Node action. Pages are real tabs, so scripts run once and
// reads come back directly. Node only.

/**
 * Chromium answers its /json/version (where puppeteer finds the browser's WebSocket) only for a Host that is an IP
 * address or localhost, so a host name like `chromium` is resolved first.
 */
export async function debuggerUrl(url: string): Promise<string> {
  const parsed = new URL(url);
  const host = parsed.hostname;
  if (host !== "localhost" && !/^[\d.]+$/.test(host) && !host.startsWith("[")) {
    const { address, family } = await lookup(host);
    parsed.hostname = family === 6 ? `[${address}]` : address;
  }
  return parsed.toString().replace(/\/+$/, "");
}

class ChromiumPage implements RenderPage {
  readonly live = true;
  private intercepting = false;
  private html = "";
  private once = new Set<string>();

  constructor(
    private readonly page: Page,
    private readonly trusted: Set<string>,
    private readonly csp: string,
  ) {}

  async setViewport(viewport: { width: number; height: number; deviceScaleFactor: number }) {
    await this.page.setViewport(viewport);
  }

  /**
   * Serves the page at RENDER_URL from here (an https address, so the page is a secure context) with RENDER_CSP (and
   * the runtime script paths the renderer was given, renderCsp),
   * and lets it load only what `mayLoad` allows: the page is agent-written HTML.
   */
  async setContent(html: string) {
    this.html = html;
    this.once.clear();
    if (!this.intercepting) {
      this.intercepting = true;
      await this.page.setRequestInterception(true);
      this.page.on("request", (request) => {
        if (request.isInterceptResolutionHandled()) return;
        const url = request.url();
        if (url === RENDER_URL) {
          void request.respond({
            status: 200,
            contentType: "text/html; charset=utf-8",
            headers: { "Content-Security-Policy": this.csp, "Cache-Control": "no-store" },
            body: this.html,
          });
          return;
        }
        // The deployment's own assets are fetched here and handed to the page: they may sit inside the renderer's
        // network, which the page itself is never let into (and Chrome refuses a public page anyway).
        if (onTrustedHost(url, this.trusted)) {
          const range = request.headers().range;
          // Redirects aren't followed here: the browser gets them, so every hop comes back through this check.
          void fetch(url, { redirect: "manual", ...(range ? { headers: { Range: range } } : {}) })
            .then(async (answer) => {
              const location = answer.headers.get("location");
              if (answer.status >= 300 && answer.status < 400 && location) {
                await answer.body?.cancel();
                await request.respond({ status: answer.status, headers: { location: new URL(location, url).href } });
                return;
              }
              const headers: Record<string, string> = {};
              for (const name of ["content-type", "content-range", "accept-ranges", "content-length"]) {
                const value = answer.headers.get(name);
                if (value) headers[name] = value;
              }
              headers["access-control-allow-origin"] = "*";
              await request.respond({
                status: answer.status,
                headers,
                body: Buffer.from(await answer.arrayBuffer()),
              });
            })
            .catch(() => request.abort("failed"));
          return;
        }
        void mayLoad(url, this.trusted).then(
          (ok) => (ok ? request.continue() : request.abort("blockedbyclient")),
          () => request.abort("blockedbyclient"),
        );
      });
    }
    await this.page.goto(RENDER_URL, { waitUntil: "load", timeout: 20_000 });
    // As networkidle0 waits after a navigation: fonts, images and clips the page asked for have come in.
    await this.page.waitForNetworkIdle({ idleTime: 500, timeout: 20_000 }).catch(() => {});
  }

  async run(script: PageScript, ...args: unknown[]) {
    await this.page.evaluate(expression(script, args));
  }

  async runOnce(key: string, script: string) {
    if (this.once.has(key)) return;
    await this.run(script);
    this.once.add(key);
  }

  async evaluate<T>(script: PageScript, ...args: unknown[]): Promise<T> {
    return (await this.page.evaluate(expression(script, args))) as T;
  }

  async screenshot(options: ScreenshotOptions) {
    const bytes = await this.page.screenshot({
      type: options.type,
      ...(options.type !== "png" && options.quality !== undefined ? { quality: options.quality } : {}),
      ...(options.clip ? { clip: options.clip } : {}),
      ...(options.omitBackground ? { omitBackground: true } : {}),
    });
    return new Uint8Array(bytes);
  }

  async pdf(options: PdfOptions) {
    return new Uint8Array(
      await this.page.pdf({
        preferCSSPageSize: options.preferCSSPageSize,
        printBackground: options.printBackground,
        waitForFonts: false,
        timeout: options.timeout,
      }),
    );
  }

  async close() {
    await this.page.close().catch(() => {});
  }
}

/**
 * `trustedOrigins` are the deployment's own (always loadable, fetched by the server); `scripts` are URL prefixes
 * among them that render pages may load scripts from (the Spline runtime's path, renderCsp).
 */
export function chromiumRenderer(url: string, trustedOrigins: string[] = [], scripts: string[] = []): Renderer {
  const trusted = trustedHosts([...trustedOrigins, ...scripts]);
  const csp = renderCsp(scripts);
  let browser: Promise<Browser> | null = null;
  const connect = () => {
    browser ??= debuggerUrl(url).then((browserURL) => puppeteer.connect({ browserURL, defaultViewport: null }));
    return browser;
  };
  return {
    kind: "chromium",
    live: true,
    async newPage() {
      let connected: Browser;
      try {
        connected = await connect();
      } catch (error) {
        browser = null;
        throw new Error(
          `Couldn't reach the Chromium at CHROMIUM_URL (${url}): ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      // Each render gets its own context, so cookies and storage never leak from one file's page to another's.
      const context = await connected.createBrowserContext();
      const page = await context.newPage();
      const tab = new ChromiumPage(page, trusted, csp);
      const close = tab.close.bind(tab);
      tab.close = async () => {
        await close();
        await context.close().catch(() => {});
      };
      return tab;
    },
    async release() {
      const open = browser;
      browser = null;
      if (open) await (await open.catch(() => null))?.disconnect().catch(() => {});
    },
  };
}
