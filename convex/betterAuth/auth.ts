import type { GenericCtx } from "@convex-dev/better-auth";
import type { DataModel } from "../_generated/dataModel";
import { createAuth } from "../auth";

// Static instance for `auth generate` only: the Better Auth CLI reads it to build ./schema.ts. It is never
// called with a real context, so the empty object stands in for one.
export const auth = createAuth({} as unknown as GenericCtx<DataModel>);
