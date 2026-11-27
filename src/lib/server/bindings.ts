import { env } from "cloudflare:workers";
import type { Bindings } from "./gateway";

// The Worker's bindings, from wrangler.jsonc (EMAIL, FILES) and secrets (INTERNAL_API_SECRET: `.dev.vars` locally,
// `wrangler secret put` in production). Types come from ./worker-configuration.d.ts, regenerated with
// `bun run cf-typegen` whenever wrangler.jsonc changes.
export function bindings(): Bindings {
  return env as unknown as Bindings;
}
