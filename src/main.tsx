// boot.ts runs first, before React, the router and the pages are evaluated: it opens the Convex socket, signs it in
// with the stored token and starts reading the cached dashboard from IndexedDB. A bare import, so it stays first.
import "./boot";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { bootSession, convexAuth, convexClient, persistedQueries } from "./boot";
import { MARKS, markOnce } from "./lib/perf";
import { restoreQueries } from "./lib/query-persist";
import { registerServiceWorker } from "./lib/service-worker";
import { createAppRouter } from "./router";
import "~/styles/app.css";

// The static app's entry (index.html). There is no server render: the router reads the session in the browser
// (lib/session.ts) and every page renders here.
const router = createAppRouter({ convexClient, convexAuth, session: bootSession });

// A deploy removed a chunk this tab's build still asks for (a lazy page or tool loaded for the first time after the
// deploy): load the new build rather than leave the feature broken. Once per minute at most, so a missing file on
// the new build too can't loop.
window.addEventListener("vite:preloadError", (event) => {
  try {
    const last = Number(sessionStorage.getItem("straye-reloaded-at") ?? 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem("straye-reloaded-at", String(Date.now()));
  } catch {}
  event.preventDefault();
  window.location.reload();
});

/** The longest the first render waits for the cached dashboard to come out of IndexedDB. */
const RESTORE_WAIT_MS = 200;

const restored =
  bootSession?.team != null
    ? restoreQueries(
        router.options.context.queryClient,
        `${bootSession.userId}:${bootSession.team.id}`,
        persistedQueries,
      )
    : Promise.resolve();

// Match the route now, while IndexedDB is read: the session check passes from the cached session at once, so the
// page's code and its loaders' subscriptions start before the first render instead of after it.
void router.load().catch(() => {});

const root = document.getElementById("app");
if (!root) throw new Error("index.html has no #app element.");
const render = () =>
  createRoot(root).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
// Signed out there is nothing cached to wait for; signed in, the dashboard paints from the copy, usually read
// already (boot.ts started it before this module loaded).
void restored.then(() => markOnce(MARKS.cacheRestored));
void Promise.race([restored, new Promise((done) => setTimeout(done, RESTORE_WAIT_MS))]).then(render);

registerServiceWorker();
