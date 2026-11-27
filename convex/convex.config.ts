import batchedReplay from "@convex-dev/batched-replay/convex.config.js";
import presence from "@convex-dev/presence/convex.config.js";
import workpool from "@convex-dev/workpool/convex.config.js";
import { defineApp } from "convex/server";
import betterAuth from "./betterAuth/convex.config";

const app = defineApp();
app.use(betterAuth);
// Who has a file open (live.ts), and everyone's cursors replayed smoothly from a few writes a second.
app.use(presence);
app.use(batchedReplay);
// Background work on docs (syncWork.ts): compaction and publishing, a bounded number at a time.
app.use(workpool, { name: "docWork" });

export default app;
