// Registers the service worker (scripts/service-worker.ts writes dist/sw.js at build time), which keeps the app's
// shell and code in the browser so a repeat load needs no network before it can render. Only in a built app, and
// only once the page has loaded and gone idle, so the worker's install never competes with the first paint.
// `bun run dev` never registers it, and unregisters one a preview build left on the same origin: a worker serving
// built files would hide every change Vite makes.

export function registerServiceWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  if (!import.meta.env.PROD) {
    void navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => Promise.all(registrations.map((registration) => registration.unregister())))
      .catch(() => {});
    return;
  }
  const register = () => void navigator.serviceWorker.register("/sw.js").catch(() => {});
  const whenIdle = () =>
    "requestIdleCallback" in window
      ? window.requestIdleCallback(register, { timeout: 5_000 })
      : setTimeout(register, 1_000);
  if (document.readyState === "complete") whenIdle();
  else window.addEventListener("load", whenIdle, { once: true });
}
