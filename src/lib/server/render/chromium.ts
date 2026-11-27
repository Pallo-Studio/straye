import { lookup } from "node:dns/promises";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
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
  constructor(private readonly page: Page) {}

  async setViewport(viewport: { width: number; height: number; deviceScaleFactor: number }) {
    await this.page.setViewport(viewport);
  }

  async setContent(html: string) {
    await this.page.setContent(html, { waitUntil: "load", timeout: 20_000 });
    // As networkidle0 waits after a navigation: fonts, images and clips the page asked for have come in.
    await this.page.waitForNetworkIdle({ idleTime: 500, timeout: 20_000 }).catch(() => {});
  }

  async run(script: PageScript, ...args: unknown[]) {
    await this.page.evaluate(expression(script, args));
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

export function chromiumRenderer(url: string): Renderer {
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
      const tab = new ChromiumPage(page);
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
