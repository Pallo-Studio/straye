import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

// The app's service worker, written to dist/sw.js by `vite build` (never in `bun run dev`; src/lib/service-worker.ts
// registers it). It keeps the app shell in the browser so a repeat load renders without waiting on the network:
//
// - Hashed files under /assets/ are cache-first, forever: a changed file gets a new name. Those the app may need
//   are fetched when the worker installs (after the first load has gone idle); anything else is kept on first use.
// - Page loads get the cached index.html at once (stale-while-revalidate): the network copy replaces it for the next
//   load, so a new deploy shows up on the load after the one that fetched it.
// - Nothing else is touched. Convex (its socket and HTTP site), the asset origin and Google Fonts go to the network
//   with the browser's own HTTP caching, as without a worker.

/** Files bigger than this are kept on first use rather than fetched at install (the icon sets for the icon search). */
const PRECACHE_MAX_BYTES = 1024 * 1024;
const PRECACHE_TYPES = /\.(js|css|woff2|svg|png|webp)$/;

export function serviceWorker(build: string): Plugin {
  const sizes = new Map<string, number>();
  let outDir = "dist";
  return {
    name: "straye-service-worker",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    generateBundle(_, bundle) {
      for (const [fileName, output] of Object.entries(bundle)) {
        const size = output.type === "chunk" ? Buffer.byteLength(output.code) : output.source.length;
        sizes.set(fileName, size);
      }
    },
    writeBundle() {
      const precache = [...sizes]
        .filter(([fileName]) => fileName.startsWith("assets/") && PRECACHE_TYPES.test(fileName))
        .filter(([, size]) => size <= PRECACHE_MAX_BYTES)
        .map(([fileName]) => `/${fileName}`)
        .sort();
      writeFileSync(join(outDir, "sw.js"), workerSource(build, precache));
    },
  };
}

function workerSource(build: string, precache: string[]) {
  return `// Straye's service worker, written by scripts/service-worker.ts at build time. Build ${build}.
const BUILD = ${JSON.stringify(build)};
const PRECACHE = ${JSON.stringify(precache)};
const ASSETS = "straye-assets-" + BUILD;
const SHELL = "straye-shell";
const SHELL_KEY = "/index.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const assets = await caches.open(ASSETS);
      // Files an earlier build already kept are copied over rather than downloaded again.
      await Promise.all(
        PRECACHE.map(async (url) => {
          if (await assets.match(url)) return;
          const kept = await caches.match(url);
          const response = kept || (await fetch(url).catch(() => null));
          if (response && response.ok) await assets.put(url, response);
        }),
      );
      const shell = await caches.open(SHELL);
      const page = await fetch(SHELL_KEY, { cache: "no-cache" }).catch(() => null);
      if (page && page.ok) await shell.put(SHELL_KEY, page);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // This build's files and the previous build's (a tab still on it may load one of its chunks); older go.
      const builds = (await caches.keys()).filter((name) => name.startsWith("straye-assets-") && name !== ASSETS).sort();
      await Promise.all(builds.slice(0, -1).map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(fromCache(request));
    return;
  }
  // A page load anywhere in the app (not a file such as /favicon.svg): the app shell.
  if (request.mode === "navigate" && !/\\.[a-z0-9]+$/i.test(url.pathname)) {
    event.respondWith(shell(event));
  }
});

async function fromCache(request) {
  // This build's cache first (an exact lookup in one cache is the quick one), then an earlier build's.
  const kept = (await (await assetCache()).match(request)) || (await caches.match(request));
  if (kept) return kept;
  const response = await fetch(request);
  if (response.ok) {
    const copy = response.clone();
    assetCache().then((cache) => cache.put(request, copy)).catch(() => {});
  }
  return response;
}

let assets = null;
function assetCache() {
  assets = assets || caches.open(ASSETS);
  return assets;
}

async function shell(event) {
  const cache = await caches.open(SHELL);
  const kept = await cache.match(SHELL_KEY);
  const fresh = fetch(event.request)
    .then(async (response) => {
      const type = response.headers.get("content-type") || "";
      if (response.ok && type.includes("text/html")) await cache.put(SHELL_KEY, response.clone());
      return response;
    });
  if (kept) {
    event.waitUntil(fresh.catch(() => {}));
    return kept;
  }
  return fresh;
}
`;
}
