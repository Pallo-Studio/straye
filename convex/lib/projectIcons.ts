// A project's icon from its website: GET <CONVEX_SITE_URL>/project-icon?domain=acme.com[&candidate=1] (http.ts)
// reads the site's homepage head for its declared icons and redirects to one. Only public HTTPS names, checked
// through DNS over HTTPS before every fetch (each redirect and each icon too), and only text/html pages, read up to
// their </head>, so it can't be pointed at private addresses or made to download much.
import { Parser } from "htmlparser2";
import { projectDomain } from "./projectIdentity";

const MAX_HTML = 128 * 1024;
const MAX_REDIRECTS = 4;
const CACHE_SECONDS = 300;

/** Only public HTTPS names, including every redirect and declared CDN icon. */
function websiteUrl(value: string, base?: string): URL {
  const url = new URL(value, base);
  if (url.protocol !== "https:") throw new Error("HTTPS required");
  projectDomain(url.href);
  return url;
}

export function declaredIcons(html: string, pageUrl: string): string[] {
  let base = pageUrl;
  let hasBase = false;
  const icons: { href: string; priority: number }[] = [];
  const parser = new Parser({
    onopentag(tag, attributes) {
      if (tag === "base" && attributes.href && !hasBase) {
        hasBase = true;
        try {
          base = websiteUrl(attributes.href, pageUrl).href;
        } catch {
          /* Keep the page URL. */
        }
      }
      if (tag !== "link" || !attributes.href || icons.length >= 16) return;
      const rel = (attributes.rel ?? "").toLowerCase().split(/\s+/);
      if (rel.includes("icon")) icons.push({ href: attributes.href, priority: 0 });
      else if (rel.includes("apple-touch-icon")) icons.push({ href: attributes.href, priority: 1 });
    },
  });
  parser.end(html);
  return icons
    .sort((a, b) => a.priority - b.priority)
    .flatMap(({ href }) => {
      try {
        return [websiteUrl(href, base).href];
      } catch {
        return [];
      }
    });
}

export function publicAddress(address: string): boolean {
  if (address.includes(":")) {
    // Accept global unicast only, excluding documentation and transition ranges.
    return (
      /^[23][0-9a-f]{3}:/i.test(address) && !/^2002:/i.test(address) && !/^2001:(?:0*(db8|0|2|10|20))?:/i.test(address)
    );
  }
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a = 0, b = 0, c = 0] = parts;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

async function publicHost(url: URL, fetcher: typeof fetch, signal: AbortSignal) {
  const answers = await Promise.all(
    ["A", "AAAA"].map(async (type) => {
      const dns = new URL("https://cloudflare-dns.com/dns-query");
      dns.searchParams.set("name", url.hostname);
      dns.searchParams.set("type", type);
      const response = await fetcher(dns.href, { headers: { Accept: "application/dns-json" }, signal });
      if (!response.ok) throw new Error("DNS lookup failed");
      const result = (await response.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
      if (result.Status !== 0) throw new Error("DNS lookup failed");
      return (result.Answer ?? [])
        .filter((answer) => answer.type === 1 || answer.type === 28)
        .map((answer) => answer.data);
    }),
  );
  const addresses = answers.flat();
  if (!addresses.length || !addresses.every(publicAddress)) throw new Error("Public website required");
}

async function boundedHtml(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let html = "";
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return html + decoder.decode();
      html += decoder.decode(chunk.value.subarray(0, MAX_HTML - bytes), { stream: true });
      bytes += chunk.value.byteLength;
      if (/<\/head\s*>/i.test(html)) return html;
      if (bytes > MAX_HTML) throw new Error("Page head is too large");
    }
  } finally {
    await reader.cancel();
  }
}

export async function discoverProjectIcon(
  domain: string,
  fetcher: typeof fetch = fetch,
  candidateIndex = 0,
): Promise<string | null> {
  const signal = AbortSignal.timeout(6000);
  let url = websiteUrl(`https://${domain}/`);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await publicHost(url, fetcher, signal);
    const response = await fetcher(url.href, {
      redirect: "manual",
      signal,
      credentials: "omit",
      headers: { Accept: "text/html", "User-Agent": "Straye-Studio/1.0 (project icon)" },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("Location");
      if (!location) return null;
      url = websiteUrl(location, url.href);
      continue;
    }
    if (!response.ok || !response.headers.get("Content-Type")?.includes("text/html")) {
      await response.body?.cancel();
      return null;
    }
    const candidates = declaredIcons(await boundedHtml(response), url.href);
    for (const candidate of candidates.slice(candidateIndex)) {
      try {
        await publicHost(new URL(candidate), fetcher, signal);
        return candidate;
      } catch {
        if (signal.aborted) return null;
      }
    }
    return null;
  }
  return null;
}

/** Redirect instead of proxying third-party SVG content onto the studio origin. */
export async function handleProjectIcon(
  request: Request,
  options: { fetcher?: typeof fetch; cache?: Cache } = {},
): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
  let domain: string;
  let candidateIndex: number;
  try {
    const params = new URL(request.url).searchParams;
    candidateIndex = Number(params.get("candidate") ?? "0");
    if (!Number.isInteger(candidateIndex) || candidateIndex < 0 || candidateIndex > 2)
      throw new Error("Invalid candidate");
    const normalized = projectDomain(params.get("domain") ?? "");
    if (!normalized) throw new Error("Missing domain");
    domain = normalized;
  } catch {
    return new Response(null, { status: 400 });
  }
  const cache =
    options.cache ?? (typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined);
  const key = new URL(`/project-icon?domain=${encodeURIComponent(domain)}&candidate=${candidateIndex}`, request.url)
    .href;
  let icon = await cache
    ?.match(key)
    .then((hit) => hit?.text())
    .catch(() => undefined);
  if (icon === undefined) {
    try {
      icon = (await discoverProjectIcon(domain, options.fetcher, candidateIndex)) ?? "";
    } catch {
      icon = "";
    }
    await cache
      ?.put(key, new Response(icon, { headers: { "Cache-Control": `public, max-age=${icon ? CACHE_SECONDS : 60}` } }))
      .catch(() => {});
  }
  if (!icon) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  const target = new URL(icon);
  // Don't disturb signed query strings. Plain icon URLs are rechecked each refresh window.
  if (!target.search)
    target.searchParams.set("straye_refresh", String(Math.floor(Date.now() / (CACHE_SECONDS * 1000))));
  // The browser may reuse the answer for the rest of the window; the next window asks again.
  return new Response(null, {
    status: 302,
    headers: { Location: target.href, "Cache-Control": `private, max-age=${CACHE_SECONDS}` },
  });
}
