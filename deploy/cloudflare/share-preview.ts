// The one piece of code in front of the static app: link previews for share links. Cloudflare runs it only for
// /f/<slug> (wrangler.jsonc, assets.run_worker_first); every other request is a plain static asset.
//
// A chat app or social site unfurling https://app.straye.dev/f/<slug> reads Open Graph tags from the HTML and runs no
// script, so the app's own shell (index.html, which names nothing) would preview as a bare "Straye". This serves the
// same shell with the file's name, team and thumbnail written into its head, read from Convex (sharing.preview,
// which answers only for files shared with anyone who has the link) and cached for a minute. Anything else (a
// private file, a bad slug, Convex not answering) gets the plain shell: the app in the browser decides what to show.

/** The bindings and vars this needs (wrangler.jsonc). */
export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  /** The Convex deployment's URL (https://<deployment>.convex.cloud), where sharing.preview is asked. */
  CONVEX_URL: string;
}

type WaitUntil = { waitUntil(promise: Promise<unknown>): void };

export type SharePreview = { name: string; teamName: string; thumbnailUrl: string | null };

const SHARE_PATH = /^\/f\/(\w{6,40})\/?$/;
/** How long a preview (and the page carrying it) may be reused. Renaming a file shows within this. */
const PREVIEW_TTL_S = 60;
const MARKER = "<!-- og:tags -->";

export default {
  fetch: (request: Request, env: Env, ctx?: WaitUntil) => handleShare(request, env, ctx),
};

export async function handleShare(request: Request, env: Env, ctx?: WaitUntil): Promise<Response> {
  const url = new URL(request.url);
  // The SPA shell, as Cloudflare serves it for any app route.
  const shell = await env.ASSETS.fetch(new Request(new URL("/", url), { method: "GET", headers: request.headers }));
  const slug = SHARE_PATH.exec(url.pathname)?.[1];
  if (!slug || !shell.ok || (request.method !== "GET" && request.method !== "HEAD")) return shell;

  const preview = await cachedPreview(slug, env, ctx).catch(() => null);
  const headers = new Headers(shell.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.delete("Content-Length");
  headers.delete("ETag");
  if (!preview) {
    headers.set("Cache-Control", "no-cache");
    return new Response(shell.body, { status: 200, headers });
  }
  headers.set("Cache-Control", `public, max-age=${PREVIEW_TTL_S}`);
  const html = withPreview(await shell.text(), preview, url);
  return new Response(request.method === "HEAD" ? null : html, { status: 200, headers });
}

/** index.html with the preview's tags in its head, and the tab named after the file. */
export function withPreview(html: string, preview: SharePreview, url: URL): string {
  const title = `${preview.name} | Straye`;
  const description = `${preview.name}, a file from ${preview.teamName} on Straye.`;
  const meta = (key: "property" | "name", name: string, content: string) =>
    `<meta ${key}="${name}" content="${escapeHtml(content)}" />`;
  const tags = [
    meta("property", "og:type", "website"),
    meta("property", "og:site_name", "Straye"),
    meta("property", "og:title", preview.name),
    meta("property", "og:description", description),
    meta("property", "og:url", `${url.origin}${url.pathname}`),
    meta("name", "description", description),
    meta("name", "twitter:card", preview.thumbnailUrl ? "summary_large_image" : "summary"),
    meta("name", "twitter:title", preview.name),
    ...(preview.thumbnailUrl
      ? [meta("property", "og:image", preview.thumbnailUrl), meta("name", "twitter:image", preview.thumbnailUrl)]
      : []),
  ].join("\n    ");
  const titled = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`);
  return titled.includes(MARKER) ? titled.replace(MARKER, tags) : titled.replace("</head>", `${tags}\n  </head>`);
}

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );
}

/** sharing.preview through the Workers cache, so a link pasted into a busy channel asks Convex once a minute. */
async function cachedPreview(slug: string, env: Env, ctx?: WaitUntil): Promise<SharePreview | null> {
  const cache = typeof caches === "undefined" ? null : await caches.open("share-preview").catch(() => null);
  const key = new Request(`https://share-preview.invalid/${slug}`);
  const hit = await cache?.match(key);
  if (hit) return (await hit.json()) as SharePreview | null;
  const preview = await askConvex(slug, env);
  const stored = Response.json(preview, { headers: { "Cache-Control": `public, max-age=${PREVIEW_TTL_S}` } });
  const put = cache?.put(key, stored);
  if (put) ctx?.waitUntil(put.catch(() => {}));
  return preview;
}

/** A public Convex query over Convex's HTTP API: no client library, one request. */
export async function askConvex(slug: string, env: Env): Promise<SharePreview | null> {
  const base = env.CONVEX_URL.replace(/\/+$/, "");
  const response = await fetch(`${base}/api/query`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: "sharing:preview", args: { slug }, format: "json" }),
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { status?: string; value?: SharePreview | null };
  return body.status === "success" ? (body.value ?? null) : null;
}
