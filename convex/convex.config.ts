import actionRetrier from "@convex-dev/action-retrier/convex.config.js";
import batchedReplay from "@convex-dev/batched-replay/convex.config.js";
import presence from "@convex-dev/presence/convex.config.js";
import r2 from "@convex-dev/r2/convex.config.js";
import rateLimiter from "@convex-dev/rate-limiter/convex.config.js";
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
// Stored blobs go to an R2 bucket when R2_* is set (lib/blobStore.ts); unused otherwise.
app.use(r2);
// Cloudflare Browser Rendering REST calls, retried on rate limits and transient failures (render.ts).
app.use(actionRetrier);

// Abuse limits and the weekly MCP quota (lib/limits.ts).
app.use(rateLimiter);

export default app;
