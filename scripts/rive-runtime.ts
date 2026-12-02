import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

// The Rive runtime's own files, served from this app's origin at a pinned path (@straye/doc RIVE_RUNTIME_PATH,
// /vendor/rive/<version>/), never from a CDN:
//   rive.wasm, rive_fallback.wasm  what @rive-app/canvas loads in the editor (src/editor/embeds/rive-runtime.ts)
//   rive.js                        the runtime's script, which the server hands the render page through the DevTools
//                                  protocol for screenshots and exports (src/lib/server/mcp/embeds.ts)
// `bun run dev` answers them from node_modules; `vite build` copies them into dist. The version in the path is the
// installed package's, which must match RIVE_RUNTIME_VERSION (a test checks).

const FILES: Record<string, string> = {
  "rive.wasm": "application/wasm",
  "rive_fallback.wasm": "application/wasm",
  "rive.js": "text/javascript; charset=utf-8",
};

function runtimeDir(): { dir: string; version: string } {
  const require = createRequire(import.meta.url);
  const manifest = require.resolve("@rive-app/canvas/package.json");
  const version = (JSON.parse(readFileSync(manifest, "utf8")) as { version: string }).version;
  return { dir: dirname(manifest), version };
}

export function riveRuntime(): Plugin {
  const { dir, version } = runtimeDir();
  const base = `/vendor/rive/${version}/`;
  return {
    name: "straye-rive-runtime",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split("?")[0] ?? "";
        if (!path.startsWith(base)) return next();
        const file = path.slice(base.length);
        const type = FILES[file];
        if (!type) return next();
        response.setHeader("Content-Type", type);
        response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        // The render page (another origin) fetches the wasm, and the server reads the script.
        response.setHeader("Access-Control-Allow-Origin", "*");
        response.end(readFileSync(join(dir, file)));
      });
    },
    generateBundle() {
      for (const file of Object.keys(FILES))
        this.emitFile({ type: "asset", fileName: `${base.slice(1)}${file}`, source: readFileSync(join(dir, file)) });
    },
  };
}
