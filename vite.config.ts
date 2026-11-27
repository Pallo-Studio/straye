import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

// Pre-bundled up front for both environments. When Vite discovers one at request time it re-optimizes in a
// separate pass and reloads the SSR program, which then holds two copies of React ("reading 'useContext' of null",
// "Invalid hook call") and of yjs ("Yjs was already imported"). A cold start's scan finds every import, but a cache
// left by another branch (or a new import) doesn't, so every bare import either environment makes is listed here:
// the dep cache is rebuilt at startup whenever one is missing, never mid-request.
const deps = [
  "react",
  "react-dom",
  "react-dom/client",
  "react-dom/server",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "@tanstack/react-router > @tanstack/react-store",
  "@tanstack/react-router-ssr-query",
  "@convex-dev/better-auth/react-start",
  "convex/server",
  "convex/values",
  // Reads uploaded font files in the browser.
  "fontkit",
  "motion/react",
  "@base-ui/react/alert-dialog",
  "@base-ui/react/context-menu",
  "@base-ui/react/dialog",
  "@base-ui/react/menu",
  "@base-ui/react/popover",
  "@base-ui/react/select",
  "@base-ui/react/toggle",
  "@base-ui/react/toggle-group",
  "@base-ui/react/tooltip",
  "@convex-dev/better-auth/react",
  "@convex-dev/better-auth/client/plugins",
  "better-auth/react",
  "@better-auth/passkey/client",
  "@hugeicons/react",
  "@hugeicons/core-free-icons",
  "@tanstack/react-query",
  "convex/react",
  "convex-helpers/react/cache",
  "convex-helpers/react/cache/hooks",
  "@convex-dev/react-query",
  // The editor's live doc. One copy of yjs matters: two break its type checks ("Yjs was already imported").
  "yjs",
  "y-indexeddb",
  "y-protocols/sync",
  "y-protocols/awareness",
  "lib0/decoding",
  "lib0/encoding",
  "fractional-indexing",
  "modern-screenshot",
  // Boolean operations (packages/doc/src/boolean.ts), in the editor and the Worker.
  "paper/dist/paper-core",
  // Shader fills (Paper Shaders) and video export's muxer.
  "@paper-design/shaders",
  "@paper-design/shaders-react",
  "mediabunny",
];

// Outline stroke uses paperjs-offset, loaded by the editor when it is used. Its import of "paper" (the full build,
// whose Node branch drags in jsdom) is pointed at the headless core the booleans already use (see resolve.alias), and
// it stays out of the dep cache: pre-bundled, it would carry a paper.js of its own and refuse the editor's paths
// (it checks instanceof). The editor imports "paper" too, which the cache holds once for both.
const browserOnly = ["paper"];
const browserExcluded = ["paperjs-offset"];

// The MCP server and its Browser Rendering client, imported by the Worker only.
const workerOnly = ["@modelcontextprotocol/server", "@cloudflare/puppeteer"];

export default defineConfig({
  plugins: [
    // Runs the SSR environment inside workerd, so dev matches what ships to Cloudflare Workers.
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    tsconfigPaths({ projects: ["./tsconfig.json"] }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
  // Yjs checks its own identity at import time, so a second copy (a nested install, or a dep that Vite discovers
  // mid-session and re-bundles) breaks the doc and SSR with "Yjs was already imported". Pin one copy everywhere.
  resolve: {
    dedupe: ["yjs", "y-protocols", "y-indexeddb", "lib0"],
    alias: [{ find: /^paper$/, replacement: "paper/dist/paper-core.js" }],
  },
  optimizeDeps: { include: [...deps, ...browserOnly], exclude: browserExcluded },
  // The icon search worker (src/editor/icon-library/worker.ts) loads each icon set as a chunk of its own on first use;
  // the default iife format can't split, and would put both sets (four megabytes) in the worker itself.
  worker: { format: "es" },
  environments: {
    ssr: {
      // The Worker environment trusts its dep cache whatever the include list says (the list is not in its config
      // hash), so a cache from another branch misses new imports and they get discovered mid-request. Rebuilding
      // it at every start costs a few seconds and never serves a stale one.
      optimizeDeps: { include: [...deps, ...workerOnly], force: true },
    },
  },
  server: {
    // the marketing site owns 5173. Canvas stays on 5174 so both can run at once, and strictPort keeps SITE_URL (the
    // passkey origin set on the dev Convex deployment) from silently drifting to another port.
    port: 5174,
    strictPort: true,
    // Agent worktrees live under .claude/; their config files must not trigger reloads here.
    watch: { ignored: ["**/.claude/**", "**/.convex-tmp/**"] },
  },
});
