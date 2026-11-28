import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Turns new doc updates into publishing, compaction, edit reports and autosaves (syncWork.ts). Reads only when
// nothing changed, so an idle deployment writes nothing.
crons.interval("sync sweep", { seconds: 2 }, internal.syncWork.sweep, {});
// Agents whose working indicators ran out leave the file's presence (live.ts).
crons.interval("expire agent presence", { minutes: 1 }, internal.live.expireAgents, {});

// Uploads handed a target and never finished lose their bytes (uploads.ts).
crons.interval("expire uploads", { hours: 1 }, internal.uploads.expire, {});

// Workspaces unpaid for 14 days go read only (billing.ts). Does nothing where billing is off.
crons.daily("billing dunning", { hourUTC: 6, minuteUTC: 0 }, internal.billing.dunning, {});

export default crons;
