import { type LookupAddress, lookup as lookupCallback } from "node:dns";
import { lookup } from "node:dns/promises";
import { isIP, type LookupFunction } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";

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
 * limit. Images, clips and fonts load from anywhere the network rules below allow. 'wasm-unsafe-eval' is the one
 * thing script-src grants: compiling WebAssembly, which the Rive runtime the server puts in the page needs
 * (mcp/embeds.ts) and the page's policy does gate, even for DevTools code. It runs no script: with no source
 * allowed, the page's own markup still can't start one, so nothing of the page's can reach WebAssembly.
 */
export const RENDER_CSP =
  "default-src 'none'; script-src 'wasm-unsafe-eval'; img-src * data: blob:; media-src * data: blob:; " +
  "style-src 'unsafe-inline' https://fonts.googleapis.com; font-src * data:; connect-src * data: blob:";

/**
 * RENDER_CSP, letting scripts load from `scripts` too: URL prefixes on the deployment's own origin, where it serves a
 * pinned runtime (the Spline runtime, mcp/spline-embeds.ts, which is too large to hand over inline). The page's own
 * markup gains nothing it could use: the only scripts there are that runtime's files, each served as published.
 * Workers may start from blob: URLs, as the runtime starts its Draco decoder, splat sorter and navmesh: with no
 * worker-src they would fall back to script-src, which has no blob:. The page's markup still runs no script that
 * could make one.
 */
export function renderCsp(scripts: string[] = []): string {
  const sources = scripts
    .map((prefix) => prefix.trim())
    .filter((prefix) => /^https?:\/\/[^\s;,'"]+$/.test(prefix))
    .map((prefix) => (prefix.endsWith("/") ? prefix : `${prefix}/`));
  if (!sources.length) return RENDER_CSP;
  return `${RENDER_CSP.replace("script-src 'wasm-unsafe-eval'", `script-src 'wasm-unsafe-eval' ${sources.join(" ")}`)}; worker-src blob:`;
}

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

/** The eight 16-bit groups of an IPv6 address (with any dotted IPv4 tail folded in), or null when malformed. */
function groupsOf(address: string): number[] | null {
  let text = address.toLowerCase().split("%")[0] ?? "";
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)?.[1];
  if (dotted) {
    const [a = 0, b = 0, c = 0, d = 0] = dotted.split(".").map(Number);
    text = `${text.slice(0, -dotted.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = "", tail] = text.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? left.length !== 8 : missing < 0) return null;
  const groups = [...left, ...Array(tail === undefined ? 0 : missing).fill("0"), ...right].map((g) => parseInt(g, 16));
  return groups.some((g) => Number.isNaN(g)) ? null : groups;
}

function privateV6(address: string): boolean {
  const groups = groupsOf(address);
  if (!groups) return true;
  const [g0 = 0, , , , g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  const v4 = () => `${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`;
  // An IPv4 address in IPv6 clothing (mapped ::ffff:a.b.c.d, or the old compatible ::a.b.c.d), however written.
  if (groups.slice(0, 4).every((g) => g === 0) && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
    if (g5 === 0 && g6 === 0 && g7 <= 1) return true; // :: and ::1
    return privateV4(v4());
  }
  // NAT64 (64:ff9b::a.b.c.d) carries an IPv4 address too.
  if (g0 === 0x64 && groups[1] === 0xff9b) return privateV4(v4());
  return (g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xff00) === 0xff00;
}

/** Whether an address is one the renderer must not reach for a page. */
export function privateAddress(address: string): boolean {
  return isIP(address) === 6 ? privateV6(address) : privateV4(address);
}

/**
 * Hosts the deployment serves pages' assets from (its asset origin and Convex site), always allowed. An origin given
 * with a path is trusted only under it ("host/path/"): the app, for the Rive runtime it serves.
 */
export function trustedHosts(origins: string[]): Set<string> {
  const hosts = new Set<string>(FONT_HOSTS);
  for (const origin of origins) {
    try {
      const url = new URL(origin);
      const path = url.pathname.replace(/\/+$/, "");
      hosts.add(path ? `${url.host}${path}/` : url.host);
    } catch {}
  }
  return hosts;
}

/** Whether a parsed URL is on a trusted host, or under a trusted host's path (its path as the URL parser left it). */
function trustedUrl(url: URL, trusted: Set<string>): boolean {
  if (trusted.has(url.host)) return true;
  const at = `${url.host}${url.pathname}`;
  for (const entry of trusted) if (entry.endsWith("/") && at.startsWith(entry)) return true;
  return false;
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
  if (trustedUrl(parsed, trusted)) return true;
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) return false;
  const addresses = isIP(host) ? [host] : await resolve(host).catch(() => []);
  return addresses.length > 0 && !addresses.some(privateAddress);
}

/** Whether `url` is on one of the deployment's own origins (served to the page by the renderer, not the browser). */
export function onTrustedHost(url: string, trusted: Set<string>): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && trustedUrl(parsed, trusted);
  } catch {
    return false;
  }
}

/** A DNS lookup for sockets that fails when the name resolves to any address `privateAddress` refuses. */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookupCallback(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) return callback(error, "", 4);
    if (!addresses.length || addresses.some((entry) => privateAddress(entry.address)))
      return callback(Object.assign(new Error(`${hostname} isn't on the public internet`), { code: "EACCES" }), "", 4);
    const first = addresses[0] as LookupAddress;
    if (options.all) (callback as unknown as (error: null, all: LookupAddress[]) => void)(null, addresses);
    else callback(null, first.address, first.family);
  });
};

/** Connections whose every address is checked as it is dialled: a name can't answer one address to a check and another to the fetch. */
const publicAgent = new Agent({ connect: { lookup: publicLookup } });

/**
 * fetch for URLs agents hand over (place_rive's url), Node only: it reaches the public internet and nothing else. A
 * literal address is checked here, a name as its connection resolves it (publicLookup), so the address checked is
 * the address dialled.
 */
export const publicFetch = ((input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && privateAddress(host)) return Promise.reject(new Error(`${host} isn't on the public internet`));
  return undiciFetch(url, { ...(init as object), dispatcher: publicAgent });
}) as unknown as typeof fetch;
