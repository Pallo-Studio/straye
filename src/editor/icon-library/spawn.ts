// Starts the icon search worker. A module of its own, imported only in the browser (client.ts): the server build
// never loads it, so it never bundles the worker and the icon sets the worker loads.
export const spawnIconWorker = () =>
  new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "icon-search" });
