import type { Plugin } from "vite";

// The pages a signed-in load lands on are split into chunks of their own (the router's code splitting), which the
// browser only learns about once the app has run and matched the route: a second round of requests after the first.
// This writes a small script into the built index.html that adds <link rel="modulepreload"> for the chunks of the
// page being opened, so they load alongside the app's own code: with a cached session (lib/session-snapshot.ts) the
// dashboard's, or a file's with the editor; signed out, the sign-in page's, where any page behind sign-in sends you.
// Public pages (a join link, a shared file) preload nothing.

/** Route modules (relative to src/routes) whose split chunks a dashboard load needs. */
const DASHBOARD = ["_app.tsx", "_app/index.tsx", "_app/files.tsx", "_app/files.index.tsx", "_app/files.$folderId.tsx"];
/** And a file's: its route and the editor (src/editor/load-editor.ts imports it lazily). */
const FILE = ["file.$fileId.tsx"];
const EDITOR = "src/editor/editor.tsx";
/** Where a signed-out visit lands, unless it opened one of the PUBLIC pages. */
const SIGN_IN = ["sign-in.tsx"];
const PUBLIC = ["/join/", "/f/", "/proto/", "/setup", "/reset-password", "/oauth/", "/add-passkey"];

type Chunk = {
  fileName: string;
  imports: string[];
  facadeModuleId: string | null;
  isEntry: boolean;
  moduleIds?: string[];
};

/**
 * Runtimes loaded only when a page needs one (the Rive runtime, src/editor/embeds/rive-runtime.ts, about 200 KB of
 * script and 2 MB of wasm): never preloaded, even should a static import ever reach them.
 */
const LAZY_RUNTIMES = /[\\/]node_modules[\\/](?:.*[\\/])?@rive-app[\\/]/;

/** Whether a chunk holds a lazy runtime's code. */
export function holdsLazyRuntime(chunk: Pick<Chunk, "moduleIds">): boolean {
  return (chunk.moduleIds ?? []).some((id) => LAZY_RUNTIMES.test(id));
}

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
          const chunk = byName.get(fileName);
          if (chunk && holdsLazyRuntime(chunk)) return;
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
        const signIn = closure(routeChunk(SIGN_IN));
        // Signed in: Better Auth's stored cookies (lib/stored-auth.ts) hold a session token.
        const script = `<script>(function(){try{var p=location.pathname,l=[];if((localStorage.getItem("better-auth_cookie")||"").indexOf("session_token")<0){if(!${JSON.stringify(PUBLIC)}.some(function(x){return p.indexOf(x)===0}))l=${JSON.stringify(signIn)}}else if(localStorage.getItem("straye:session"))l=p.indexOf("/file/")===0?${JSON.stringify(file)}:${JSON.stringify(dashboard)};for(var i=0;i<l.length;i++){var e=document.createElement("link");e.rel="modulepreload";e.crossOrigin="";e.href=l[i];document.head.appendChild(e)}}catch(e){}})()</script>`;
        // First thing in the head: an inline script after a stylesheet waits for it to load before it runs.
        return html.replace(/<head>/, `<head>\n    ${script}`);
      },
    },
  };
}
