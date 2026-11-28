import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

// What a render page may load. The page holds HTML an agent wrote, so the renderer is treated like any browser
// opening untrusted content: no page scripts (a CSP on the document), and no requests into the network the
// renderer itself sits in (loopback, private ranges, link-local and cloud metadata addresses), except the
// deployment's own asset and Convex origins, which a self-hosted stack serves from inside that network.

/**
 * The address render pages are served at (answered by the renderer itself, never fetched). A *.localhost origin is
 * a secure context, which WebCodecs needs for video export, and unlike an https page it loads a self-hosted
 * deployment's plain-http assets without mixed-content upgrades.
 */
export const RENDER_ORIGIN = "http://render.localhost";
export const RENDER_URL = `${RENDER_ORIGIN}/`;

/**
 * No page scripts: the renderer's own steps run through DevTools evaluation, which the page's policy doesn't
 * limit. Images, clips and fonts load from anywhere the network rules below allow.
 */
export const RENDER_CSP =
  "default-src 'none'; script-src 'none'; img-src * data: blob:; media-src * data: blob:; " +
  "style-src 'unsafe-inline' https://fonts.googleapis.com; font-src * data:; connect-src * data: blob:";

const FONT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);

function privateV4(address: string): boolean {
  const [a = 0, b = 0] = address.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function privateV6(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)?.[1];
  if (mapped) return privateV4(mapped);
  return /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || lower.startsWith("ff");
}

/** Whether an address is one the renderer must not reach for a page. */
export function privateAddress(address: string): boolean {
  return isIP(address) === 6 ? privateV6(address) : privateV4(address);
}

/** Hosts the deployment serves pages' assets from (its asset origin and Convex site), always allowed. */
export function trustedHosts(origins: string[]): Set<string> {
  const hosts = new Set<string>(FONT_HOSTS);
  for (const origin of origins) {
    try {
      hosts.add(new URL(origin).host);
    } catch {}
  }
  return hosts;
}

/**
 * Whether a render page may load `url`: data and blob URLs, the trusted hosts, and http(s) hosts that resolve only
 * to public addresses. `resolve` is injectable for tests.
 */
export async function mayLoad(
  url: string,
  trusted: Set<string>,
  resolve: (host: string) => Promise<string[]> = async (host) =>
    (await lookup(host, { all: true })).map((entry) => entry.address),
): Promise<boolean> {
  if (url.startsWith("data:") || url.startsWith("blob:")) return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  if (trusted.has(parsed.host)) return true;
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) return false;
  const addresses = isIP(host) ? [host] : await resolve(host).catch(() => []);
  return addresses.length > 0 && !addresses.some(privateAddress);
}

/** Whether `url` is on one of the deployment's own origins (served to the page by the renderer, not the browser). */
export function onTrustedHost(url: string, trusted: Set<string>): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && trusted.has(parsed.host);
  } catch {
    return false;
  }
}
