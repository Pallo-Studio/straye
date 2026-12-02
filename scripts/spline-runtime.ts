import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

// The Spline runtime's own files, served from this app's origin at a pinned path (@straye/doc SPLINE_RUNTIME_PATH,
// /vendor/spline/<version>/), never from Spline's CDN:
//   spline.js        the runtime (@splinetool/runtime's build/runtime.standalone.webgl.js) as a classic script that
//                    sets globalThis.__strayeSpline, so the editor (src/editor/embeds/spline-runtime.ts) and the
//                    server's render page (src/lib/server/mcp/spline-embeds.ts) load it the same way: a <script>
//                    tag with its SRI hash (SPLINE_SCRIPT_INTEGRITY, checked against this file in tests)
//   bevel.js, ...    the modules it imports on demand (bevel, booleans, physics, navmesh, text, audio, splats, the 2D
//                    UI layer), and their wasm
//   *.png            the textures it loads (SMAA lookup tables, skies)
//   draco_*          Google's Draco decoder (from three's copy, three@0.185.0, the release the runtime is built on),
//                    which compressed meshes need: the runtime fetches it from gstatic.com unless wasmPath is set
// Everything the runtime would fetch from cdn.spline.design, unpkg.com or gstatic.com resolves here through its
// wasmPath option. What it can't take from here (fonts a scene's text uses, Spline's AI, webhook and API services a
// scene calls) is listed in docs/agents/rive-spline.md.
// `bun run dev` answers them from node_modules; `vite build` copies them into dist. The version in the path is the
// installed package's, which must match SPLINE_RUNTIME_VERSION (a test checks).

/** The runtime's single-file WebGL build, which the classic script is made from. */
const STANDALONE = "runtime.standalone.webgl.js";
/** The served name of the classic script (@straye/doc SPLINE_SCRIPT). */
const SCRIPT = "spline.js";

const TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  wasm: "application/wasm",
  png: "image/png",
};

/** The files the runtime loads besides itself, by their name in its build folder. */
const RUNTIME_FILES = [
  "bevel.js",
  "bevel.wasm",
  "boolean.js",
  "boolean.wasm",
  "gaussian-splat-compression.js",
  "hana-ui.js",
  "hana-ui.wasm",
  "howler.js",
  "navmesh.js",
  "navmesh.wasm",
  "opentype.js",
  "physics.js",
  "physics.wasm",
  "process.js",
  "process.wasm",
  "sky-alto.png",
  "sky-cirrus.png",
  "smaa-area.png",
  "smaa-search.png",
  "smaa-node-area.png",
  "smaa-node-search.png",
];

const DRACO_FILES = ["draco_decoder.wasm", "draco_wasm_wrapper.js"];

/**
 * The runtime's ES module as a classic script: the same code in a function, with its exports set on
 * globalThis.__strayeSpline, `import.meta.url` read from the script's own URL, and the modules it imports on demand
 * resolved against that URL (a classic script would resolve "./physics.js" against the page). Throws when the build
 * no longer has the shape this expects, so an upgrade can't ship a script that doesn't load.
 */
export function classicSplineRuntime(source: string): string {
  const tail = /export\s*\{([^}]*)\};?\s*$/.exec(source);
  if (!tail) throw new Error(`${STANDALONE} no longer ends in one export list`);
  const exports = (tail[1] as string)
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [local, name] = entry.split(/\s+as\s+/);
      return `${JSON.stringify(name ?? local)}: ${local}`;
    });
  let body = source.slice(0, tail.index);
  if (/(^|[^.\w$])export\s/.test(body.replace(/"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\])*'/g, '""')))
    throw new Error(`${STANDALONE} has an export besides its last line`);
  body = body.replace(/import\.meta\.url/g, "__strayeSplineBase");
  body = body.replace(
    /import\("(\.\/[\w.-]+\.js)"\)/g,
    (_, path: string) => `import(new URL(${JSON.stringify(path)}, __strayeSplineBase).href)`,
  );
  return `(function () {
"use strict";
var __strayeSplineBase = (document.currentScript && document.currentScript.src) || globalThis.__strayeSplineBase || location.href;
${body}
globalThis.__strayeSpline = { ${exports.join(", ")} };
})();
`;
}

function packageDirs(): { runtime: string; version: string; draco: string; snippets: string[] } {
  const require = createRequire(import.meta.url);
  // The package exports no package.json: its entry (build/runtime.cjs) finds the build folder, and the manifest
  // sits above it.
  const runtime = dirname(require.resolve("@splinetool/runtime"));
  const manifest = join(dirname(runtime), "package.json");
  const version = (JSON.parse(readFileSync(manifest, "utf8")) as { version: string }).version;
  const draco = dirname(require.resolve("three/examples/jsm/libs/draco/draco_wasm_wrapper.js"));
  // The 2D UI layer's glue (hana-ui.js imports ./snippets/<hash>/js-imports.js).
  const snippets: string[] = [];
  for (const dir of readdirSync(join(runtime, "snippets")))
    for (const file of readdirSync(join(runtime, "snippets", dir))) snippets.push(`snippets/${dir}/${file}`);
  return { runtime, version, draco, snippets };
}

/** The classic script made from the installed runtime, and its SRI hash. */
export function splineScript(): { source: string; integrity: string; version: string } {
  const { runtime, version } = packageDirs();
  const source = classicSplineRuntime(readFileSync(join(runtime, STANDALONE), "utf8"));
  const integrity = `sha384-${createHash("sha384").update(source).digest("base64")}`;
  return { source, integrity, version };
}

/** Every served file: its path under the version folder, and how to read it. */
function servedFiles(): { base: string; files: Map<string, () => Buffer | string> } {
  const { runtime, version, draco, snippets } = packageDirs();
  const files = new Map<string, () => Buffer | string>();
  let script: string | null = null;
  files.set(SCRIPT, () => (script ??= splineScript().source));
  for (const file of [...RUNTIME_FILES, ...snippets]) files.set(file, () => readFileSync(join(runtime, file)));
  for (const file of DRACO_FILES) files.set(file, () => readFileSync(join(draco, file)));
  return { base: `/vendor/spline/${version}/`, files };
}

export function splineRuntime(): Plugin {
  const { base, files } = servedFiles();
  return {
    name: "straye-spline-runtime",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split("?")[0] ?? "";
        if (!path.startsWith(base)) return next();
        const file = path.slice(base.length);
        const read = files.get(file);
        if (!read) return next();
        response.setHeader("Content-Type", TYPES[file.split(".").pop() ?? ""] ?? "application/octet-stream");
        response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        // The render page (another origin) loads the script and its files.
        response.setHeader("Access-Control-Allow-Origin", "*");
        response.end(read());
      });
    },
    generateBundle() {
      for (const [file, read] of files)
        this.emitFile({ type: "asset", fileName: `${base.slice(1)}${file}`, source: read() });
    },
  };
}
