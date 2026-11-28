import type { Plugin } from "vite";

// The pages a signed-in load lands on are split into chunks of their own (the router's code splitting), which the
// browser only learns about once the app has run and matched the route: a second round of requests after the first.
// This writes a small script into the built index.html that, when this browser holds a session (the cached session
// lib/session-snapshot.ts keeps), adds <link rel="modulepreload"> for the chunks of the page being opened: the
// dashboard's, or a file's with the editor. They then load alongside the app's own code. A signed-out visit loads
// none of them, so the sign-in page stays as light as it was.

/** Route modules (relative to src/routes) whose split chunks a dashboard load needs. */
const DASHBOARD = ["_app.tsx", "_app/index.tsx", "_app/files.tsx", "_app/files.index.tsx", "_app/files.$folderId.tsx"];
/** And a file's: its route and the editor (src/editor/load-editor.ts imports it lazily). */
const FILE = ["file.$fileId.tsx"];
const EDITOR = "src/editor/editor.tsx";

type Chunk = { fileName: string; imports: string[]; facadeModuleId: string | null; isEntry: boolean };

export function routePreload(): Plugin {
  return {
    name: "straye-route-preload",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!ctx.bundle) return html;
        const chunks = Object.values(ctx.bundle).filter((output) => output.type === "chunk") as unknown as Chunk[];
        const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
        // What the entry already loads (index.html preloads it) needn't be listed again.
        const initial = new Set<string>();
        const walk = (fileName: string, into: Set<string>) => {
          if (into.has(fileName)) return;
          into.add(fileName);
          for (const next of byName.get(fileName)?.imports ?? []) walk(next, into);
        };
        for (const chunk of chunks) if (chunk.isEntry) walk(chunk.fileName, initial);
        const closure = (match: (id: string) => boolean) => {
          const files = new Set<string>();
          for (const chunk of chunks)
            if (chunk.facadeModuleId && match(chunk.facadeModuleId)) walk(chunk.fileName, files);
          return [...files].filter((file) => !initial.has(file)).map((file) => `/${file}`);
        };
        const routeChunk = (routes: string[]) => (id: string) =>
          id.includes("tsr-split") && routes.some((route) => id.split("?")[0]?.endsWith(`/src/routes/${route}`));
        const dashboard = closure(routeChunk(DASHBOARD));
        const file = closure((id) => routeChunk(FILE)(id) || id.endsWith(EDITOR));
        const script = `<script>(function(){try{if(!localStorage.getItem("straye:session"))return;var f=location.pathname.indexOf("/file/")===0;var l=f?${JSON.stringify(file)}:${JSON.stringify(dashboard)};for(var i=0;i<l.length;i++){var e=document.createElement("link");e.rel="modulepreload";e.crossOrigin="";e.href=l[i];document.head.appendChild(e)}}catch(e){}})()</script>`;
        // First thing in the head: an inline script after a stylesheet waits for it to load before it runs.
        return html.replace(/<head>/, `<head>\n    ${script}`);
      },
    },
  };
}
