// Renders each page's social card (1200 × 630, what Discord, X, Slack and iMessage show for a shared link) into
// public/og/<slug>.png, from og.json (build.ts writes it). Needs Chromium through Playwright; the cards are
// committed, so the site builds without it. Run after changing a page's title or description:
//   node site/scripts/og.mjs [chromium executable]
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const root = new URL("../", import.meta.url).pathname;
const pages = JSON.parse(readFileSync(`${root}og.json`, "utf8"));
const MARK =
  "209.76 175.27 110.86 175.27 62.06 55.94 179.25 0 472.83 .05 389.96 91.7 258.48 91.74 210.66 174.34 211.38 174.86 216.71 176.07 430.65 259.53 123.58 360.56 0 224.09 168.26 264.55 209.68 175.71 209.76 175.27";
const escapeHtml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const card = (page) => `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@500&display=block" rel="stylesheet">
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{width:1200px;height:630px;font-family:Geist,sans-serif;color:#141414;-webkit-font-smoothing:antialiased;
  background:linear-gradient(180deg,#86B3FF 0%,#C9DDFF 30%,#EEF3FC 62%,#F7F7F7 100%);padding:44px}
.panel{position:relative;height:100%;border-radius:36px;background:rgba(255,255,255,0.72);
  box-shadow:0 0 0 1.5px rgba(255,255,255,0.95),0 30px 60px -30px rgba(20,40,90,0.30);padding:56px 64px;display:flex;flex-direction:column}
.brand{display:flex;align-items:center;gap:14px;font-weight:500;font-size:34px;letter-spacing:-0.03em}
.eyebrow{margin-top:52px;font-family:"Geist Mono",monospace;font-weight:500;font-size:22px;color:#1C55C2;letter-spacing:0}
h1{margin-top:${page.eyebrow ? 14 : 56}px;font-weight:500;font-size:${page.title.length > 26 ? 76 : 88}px;line-height:1.02;letter-spacing:-0.055em;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;max-width:960px}
p{margin-top:22px;font-size:29px;line-height:1.38;color:#5C5C5C;letter-spacing:-0.015em;max-width:900px;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.foot{margin-top:auto;display:flex;align-items:center;justify-content:space-between}
.url{font-family:"Geist Mono",monospace;font-weight:500;font-size:24px;color:#5F5F66}
.pill{height:52px;padding:0 26px;border-radius:999px;background:#296FF0;color:#fff;font-weight:500;font-size:22px;
  display:flex;align-items:center;letter-spacing:-0.01em;box-shadow:0 0 0 1px #1F5FD6,inset 0 1px 0 rgba(255,255,255,0.18)}
</style></head><body><div class="panel">
<div class="brand"><svg width="40" height="40" viewBox="-8 -64 488.83 488.83" fill="#141414"><polygon points="${MARK}"/></svg>Straye</div>
${page.eyebrow ? `<div class="eyebrow">${escapeHtml(page.eyebrow)}</div>` : ""}
<h1>${escapeHtml(page.title)}</h1>
<p>${escapeHtml(page.description)}</p>
<div class="foot"><span class="url">straye.dev</span><span class="pill">Free for two editors</span></div>
</div></body></html>`;

const browser = await chromium.launch(process.argv[2] ? { executablePath: process.argv[2] } : {});
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
for (const entry of pages) {
  await page.setContent(card(entry), { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${root}public/og/${entry.slug}.png`, type: "png" });
  console.log(`og/${entry.slug}.png`);
}
await browser.close();
