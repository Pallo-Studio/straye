import { Workpool } from "@convex-dev/workpool";
import { components } from "../_generated/api";

/** Background work on docs, started by the sweep (syncWork.ts, thumbnailWork.ts): a bounded number at a time. */
export const pool = new Workpool(components.docWork, { maxParallelism: 8 });
