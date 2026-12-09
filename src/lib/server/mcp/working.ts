// The agent working indicator: every tool that reads or writes a node touches its artboard, the touch lasts 40
// seconds, and finish_working_on_nodes releases artboards early. The artboards still being worked on become the
// agent's presence in the file, with the page it touched last, so browsers that haven't loaded that page still show
// the work on it (src/editor/page-work.ts). Kept in Convex, one row per agent and file (convex/docOpsData.ts working).

/**
 * The indicator's timeout: an artboard stops showing the indicator 40 seconds after the agent last touched it, or up
 * to 5 seconds later (convex/docOpsData.ts WORKING_REFRESH_MS: touches in between don't write).
 */
export const WORKING_MS = 40_000;

export type Agent = { keyId: string; name: string };

export const agentUserId = (keyId: string) => `agent:${keyId}`;
