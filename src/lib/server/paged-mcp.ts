import {
  keyframesInStylesheet,
  type NodeData,
  type NodeSpec,
  type Page,
  type PageMeta,
  stylesheetsIn,
} from "@straye/doc";
import { data, ToolError, type ToolResult, text } from "./mcp/results";
import type { McpRoomCall } from "./mcp/room-rpc";
import type { RenderJob, RoomOutcome } from "./mcp/room-tools";
import type { Agent } from "./mcp/working";
import { type DuplicateCopy, type MoveTarget, type Received, SHELL_TOOLS } from "./page-ops";

// The MCP server on a file stored per page: no doc holds the whole file, so each call goes to the doc that holds
// what it names. Shell tools (tokens, pages, the components index) run on the file's shell doc; every other tool runs
// on the page it targets, found in this order:
//   1. the pageId argument;  2. root_node_<pageId>;  3. node ids, through the node index (locate), a layer inside an
//   instance by its instance's id (before the ";");  4. the page the person is looking at;  5. the first page.
// A call naming nodes on several pages runs once per page, one page at a time (each loads the page whole, so never
// many at once), and the results are merged. A few tools read the whole file and are put together here instead:
// get_basic_info, find_nodes and list_flows over every page, moves and duplicates between pages, and the combined
// PDF. Pure orchestration over a PagedHost: the MCP tool call's host runs each step in Convex (paged-host.ts,
// convex/docOps.ts), the tests' on in-memory docs (paged-fakes.ts).

/** What the shell can say about the file without opening a page. */
export type ShellOutline = { pages: Page[]; pageMeta: Record<string, PageMeta> };

export type ShellHost = {
  outline(): Promise<ShellOutline>;
  /** The page each node is on (the node index); nodes it doesn't know are left out. */
  locate(nodeIds: string[]): Promise<Map<string, string>>;
  /** Pages whose text (in the search index) starts with `prefix`. */
  textPages(prefix: string): Promise<string[]>;
  /** A shell tool (page-ops.ts SHELL_TOOLS) on the shell doc. */
  mcp(call: McpRoomCall): Promise<RoomOutcome>;
  /** Records what an agent touched on a page (or released), for its working indicators and presence. */
  working(agent: Agent, pageId: string | null, touched: string[], release: string[] | "all" | undefined): Promise<void>;
  /**
   * Moves between pages that wrote their target but may not have let go of their source yet, by node: noted before
   * the target is written, cleared once the source let go, so a move cut short is finished by the next move of it.
   */
  pendingMoves(nodeIds: string[]): Promise<Map<string, { from: string; to: string }>>;
  noteMoves(nodeIds: string[], from: string, to: string): Promise<void>;
  clearMoves(nodeIds: string[]): Promise<void>;
};

export type PageHost = {
  mcp(call: McpRoomCall): Promise<RoomOutcome>;
  takeForMove(nodeId: string): Promise<NodeData[]>;
  receiveMove(nodes: NodeData[], target: MoveTarget): Promise<Received>;
  releaseMove(ids: string[]): Promise<{ released: string[]; parents: { parentId: string; childIds: string[] }[] }>;
  copyForDuplicate(nodeId: string): Promise<{ spec: NodeSpec; subtree: string[] }>;
  receiveDuplicate(
    opId: string,
    copy: { spec: NodeSpec; sourceId: string },
    parentId: string | null,
  ): Promise<DuplicateCopy>;
};

export type PagedHost = { shell: ShellHost; page(pageId: string): PageHost };

/**
 * A call's outcome, with the page of each node it names and the page it ran on otherwise, so the renderer draws nodes
 * from the right page room.
 */
export type PagedOutcome = RoomOutcome & { pageOf: Record<string, string>; page: string; order: string[] };

/**
 * The nodes of a render job by page, in the file's page order (each page's nodes in the order given), for a render
 * page that draws each page from its room.
 */
export function renderGroups(
  nodeIds: string[],
  where: Pick<PagedOutcome, "pageOf" | "page" | "order">,
): { pageId: string; nodeIds: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const id of nodeIds) {
    const pageId = where.pageOf[id] ?? where.page;
    groups.set(pageId, [...(groups.get(pageId) ?? []), id]);
  }
  const rank = (pageId: string) => {
    const at = where.order.indexOf(pageId);
    return at === -1 ? Number.MAX_SAFE_INTEGER : at;
  };
  return [...groups].sort(([a], [b]) => rank(a) - rank(b)).map(([pageId, ids]) => ({ pageId, nodeIds: ids }));
}

const ROOT = "root_node_";
const rootPage = (id: string) => (id.startsWith(ROOT) ? id.slice(ROOT.length) : null);
/** A layer inside an instance is found by its instance: the part of its virtual id before the first ";". */
const baseId = (id: string) => id.split(";")[0] ?? id;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const items = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    : [];
const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** The node ids a call names (and parents it writes into), by tool. */
export function nodeIdsOf(tool: string, args: Record<string, unknown>, focus: McpRoomCall["focus"]): string[] {
  const out: (string | null)[] = [];
  switch (tool) {
    case "get_selection":
      out.push(...(focus?.selection ?? []));
      break;
    case "write_html":
      out.push(str(args.targetNodeId));
      break;
    case "create_instance":
    case "insert_icon":
      out.push(str(args.parentId));
      break;
    case "place_rive":
    case "place_spline":
      out.push(str(args.nodeId), str(args.parentId));
      break;
    case "set_instance_overrides":
      out.push(str(args.instanceId));
      break;
    case "set_breakpoint_overrides":
      out.push(str(args.breakpointId));
      break;
    case "set_text_content":
    case "rename_nodes":
    case "set_slots":
    case "set_interactions":
      out.push(...items(args.updates).map((update) => str(update.nodeId)));
      break;
    case "update_styles":
    case "set_semantics":
      out.push(...items(args.updates).flatMap((update) => strings(update.nodeIds)));
      break;
    case "duplicate_nodes":
      out.push(...items(args.nodes).flatMap((node) => [str(node.id), str(node.parentId)]));
      break;
    case "move_nodes":
      out.push(
        ...items(args.moves).flatMap((move) => [
          str(move.nodeId),
          str(move.parentId) === "root" ? null : str(move.parentId),
          str(move.before),
          str(move.after),
        ]),
      );
      break;
    case "export":
      if (args.nodes && typeof args.nodes === "object" && !Array.isArray(args.nodes))
        out.push(...Object.keys(args.nodes as Record<string, unknown>));
      break;
    default:
      out.push(str(args.nodeId), ...strings(args.nodeIds));
  }
  return [...new Set(out.filter((id): id is string => !!id))];
}

export type Routing = {
  /** The page for calls that name no node, and for nodes the shell doesn't know (the tool then says not found). */
  fallback: string;
  /** Each named node's page. */
  pageOf: Map<string, string>;
};

/**
 * Where a call goes (see the top of this file): the page each named node is on, and the page for everything else.
 * `pageId` names the fallback even when it isn't a page: the tool then answers "Page not found".
 */
export async function routeCall(
  ids: string[],
  args: Record<string, unknown>,
  context: { pages: string[]; focus: string | null; locate(ids: string[]): Promise<Map<string, string>> },
): Promise<Routing> {
  const asked = str(args.pageId);
  const fallback =
    asked ??
    (context.focus && context.pages.includes(context.focus) ? context.focus : null) ??
    context.pages[0] ??
    asked ??
    "";
  const pageOf = new Map<string, string>();
  const lookup: string[] = [];
  for (const id of ids) {
    const page = rootPage(id);
    if (page !== null) pageOf.set(id, context.pages.includes(page) ? page : fallback);
    else lookup.push(id);
  }
  const located = lookup.length ? await context.locate([...new Set(lookup.map(baseId))]) : new Map<string, string>();
  for (const id of lookup) pageOf.set(id, located.get(baseId(id)) ?? fallback);
  return { fallback, pageOf };
}

/** The pages a routing touches, in the file's page order (the fallback when it names no node). */
function pagesOf(routing: Routing, order: string[]): string[] {
  const used = new Set(routing.pageOf.values());
  if (!used.size) return [routing.fallback];
  const known = order.filter((pageId) => used.has(pageId));
  return [...known, ...[...used].filter((pageId) => !order.includes(pageId))];
}

// ---- Splitting a call between pages, and merging what each page answered ----

type Keep = (id: string) => boolean;

/** The part of a call's arguments on one page. Tools not listed run with their arguments as they are. */
const SPLIT: Record<string, (args: Record<string, unknown>, keep: Keep) => Record<string, unknown>> = {
  ...Object.fromEntries(
    [
      "get_computed_styles",
      "set_transform_3d",
      "set_animation",
      "delete_nodes",
      "detach_instance",
      "get_interactions",
      "finish_working_on_nodes",
      "export_combined_pdf",
    ].map((tool) => [
      tool,
      (args: Record<string, unknown>, keep: Keep) => ({ ...args, nodeIds: strings(args.nodeIds).filter(keep) }),
    ]),
  ),
  ...Object.fromEntries(
    ["set_text_content", "rename_nodes", "set_slots", "set_interactions"].map((tool) => [
      tool,
      (args: Record<string, unknown>, keep: Keep) => ({
        ...args,
        updates: items(args.updates).filter((update) => keep(String(update.nodeId ?? ""))),
      }),
    ]),
  ),
  ...Object.fromEntries(
    ["update_styles", "set_semantics"].map((tool) => [
      tool,
      (args: Record<string, unknown>, keep: Keep) => ({
        ...args,
        updates: items(args.updates)
          .map((update) => ({ ...update, nodeIds: strings(update.nodeIds).filter(keep) }))
          .filter((update) => update.nodeIds.length),
      }),
    ]),
  ),
  export: (args, keep) =>
    args.nodes && typeof args.nodes === "object" && !Array.isArray(args.nodes)
      ? {
          ...args,
          nodes: Object.fromEntries(Object.entries(args.nodes as Record<string, unknown>).filter(([id]) => keep(id))),
        }
      : args,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * Two pages' answers to the same tool as one: lists joined, records merged, counts added, anything else the first
 * page's. Results come back from each page in the order its nodes were asked for.
 */
export function mergeValues(a: unknown, b: unknown, key = ""): unknown {
  if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
  if (isRecord(a) && isRecord(b)) {
    const out: Record<string, unknown> = { ...a };
    for (const [k, value] of Object.entries(b)) out[k] = k in a ? mergeValues(a[k], value, k) : value;
    return out;
  }
  if (typeof a === "number" && typeof b === "number" && (key === "count" || key.endsWith("Count"))) return a + b;
  return a ?? b;
}

function parsed(result: ToolResult | undefined): unknown {
  const first = result?.content[0];
  if (!result || result.isError || result.content.length !== 1 || first?.type !== "text") return undefined;
  try {
    return JSON.parse(first.text);
  } catch {
    return undefined;
  }
}

/** The outcomes of one tool on several pages as one. The first error stands for the call. */
export function mergeOutcomes(outcomes: RoomOutcome[]): RoomOutcome {
  const [first, ...rest] = outcomes;
  if (!first) throw new Error("mergeOutcomes needs at least one outcome.");
  if (!rest.length) return first;
  const last = outcomes[outcomes.length - 1] as RoomOutcome;
  const touched = [...new Set(outcomes.flatMap((outcome) => outcome.touched))];
  const releases = outcomes.map((outcome) => outcome.release).filter((release) => release !== undefined);
  const release = releases.includes("all")
    ? ("all" as const)
    : releases.length
      ? [...new Set(releases.flatMap((each) => each as string[]))]
      : undefined;
  const wrote = outcomes.some((outcome) => outcome.wrote);
  const base: RoomOutcome = {
    header: last.header,
    touched,
    ...(release !== undefined ? { release } : {}),
    ...(wrote ? { wrote } : {}),
  };
  const failed = outcomes.find((outcome) => outcome.result?.isError);
  if (failed?.result) return { ...base, result: failed.result };
  const jobs = outcomes.map((outcome) => outcome.job).filter((job): job is RenderJob => !!job);
  if (jobs.length) return { ...base, job: mergeJobs(jobs) };
  const values: unknown[] = outcomes.map((outcome) => parsed(outcome.result));
  if (!values.includes(undefined)) {
    let merged: unknown = values[0];
    for (const value of values.slice(1)) merged = mergeValues(merged, value);
    return { ...base, result: { content: [data(merged)] } };
  }
  // Plain text answers ("OK"): the same on every page.
  return { ...base, ...(first.result ? { result: first.result } : {}) };
}

function mergeJobs(jobs: RenderJob[]): RenderJob {
  const [first] = jobs as [RenderJob, ...RenderJob[]];
  if (first.kind === "export") {
    const exports = jobs.filter((job): job is Extract<RenderJob, { kind: "export" }> => job.kind === "export");
    return {
      kind: "export",
      items: exports.flatMap((job) => job.items),
      errors: exports.flatMap((job) => job.errors),
    };
  }
  if (first.kind === "pdf") {
    const pdfs = jobs.filter((job): job is Extract<RenderJob, { kind: "pdf" }> => job.kind === "pdf");
    return { kind: "pdf", nodeIds: pdfs.flatMap((job) => job.nodeIds), name: first.name };
  }
  return first;
}

// ---- Running a call ----

type Run = { host: PagedHost; call: McpRoomCall; outline: ShellOutline; order: string[] };

/** One page's run of a tool, its touches recorded on the shell for the agent's working indicator. */
async function onPage(run: Run, pageId: string, args: Record<string, unknown>): Promise<RoomOutcome> {
  const outcome = await run.host.page(pageId).mcp({ ...run.call, args });
  if (outcome.touched.length || outcome.release)
    await run.host.shell.working(run.call.agent, pageId, outcome.touched, outcome.release);
  return outcome;
}

/** Runs one MCP call on a file. */
export async function runPagedCall(host: PagedHost, call: McpRoomCall): Promise<PagedOutcome> {
  if (SHELL_TOOLS.has(call.tool)) return { ...(await host.shell.mcp(call)), pageOf: {}, page: "", order: [] };
  const outline = await host.shell.outline();
  const order = outline.pages.map((page) => page.id);
  const run: Run = { host, call, outline, order };
  const args = call.args;
  const ids = nodeIdsOf(call.tool, args, call.focus);
  const routing = await routeCall(ids, args, {
    pages: order,
    focus: call.focus?.pageId ?? null,
    locate: (nodeIds) => host.shell.locate(nodeIds),
  });
  const pageOf = Object.fromEntries(routing.pageOf);
  // `page`: where nodes the call names but the index lacks are drawn from, the page it ran on when it ran on one.
  const done = (outcome: RoomOutcome, page = routing.fallback): PagedOutcome => ({ ...outcome, pageOf, page, order });

  if (call.tool === "get_basic_info" || call.tool === "open_file") return done(await basicInfo(run, routing.fallback));
  if (call.tool === "find_nodes" && !str(args.nodeId) && !str(args.pageId)) return done(await findEverywhere(run));
  if (call.tool === "list_flows" && !str(args.pageId)) return done(await everyPage(run, order));
  if (call.tool === "move_nodes") return done(await moveNodes(run, routing));
  if (call.tool === "duplicate_nodes") return done(await duplicateNodes(run, routing));
  if (call.tool === "boolean_nodes" && new Set(routing.pageOf.values()).size > 1)
    throw new ToolError("Boolean layers need to be on the same page.");
  if (call.tool === "write_html") await shellKeyframes(run);

  const pages = pagesOf(routing, order);
  const split = SPLIT[call.tool];
  if (pages.length === 1 || !split) {
    // One page, or a tool whose nodes must share one: the first named node's page (the tool says what it can't find).
    const pageId = pages.length === 1 ? (pages[0] as string) : (routing.pageOf.get(ids[0] ?? "") ?? routing.fallback);
    return done(await onPage(run, pageId, args), pageId);
  }
  const outcomes: RoomOutcome[] = [];
  for (const pageId of pages) {
    const keep = (id: string) => (routing.pageOf.get(id) ?? routing.fallback) === pageId;
    outcomes.push(await onPage(run, pageId, split(args, keep)));
  }
  const merged = mergeOutcomes(outcomes);
  // One PDF of every page's nodes, named after the file and listing them as asked (each page checked its own).
  if (merged.job?.kind === "pdf") merged.job = { kind: "pdf", nodeIds: strings(args.nodeIds), name: call.file.name };
  return done(merged);
}

/**
 * write_html's <style> @keyframes go on the shell first, where every page reads shared keyframes: a page's room
 * opens on a copy of the shell, so what the page's run writes there (it imports them too, to answer with them) may
 * not reach the file. Both imports name them the same way (CanvasDoc.importKeyframes): a rule whose name the file
 * uses for other keyframes comes in under the first free name, so the page's layers play the name the shell holds.
 * Rules the sanitizer refuses are left for the page's run to report.
 */
async function shellKeyframes(run: Run): Promise<void> {
  const css = stylesheetsIn(String(run.call.args.html ?? ""));
  if (!keyframesInStylesheet(css).some((rule) => !rule.errors.length && rule.css)) return;
  await run.host.shell.mcp({
    ...run.call,
    tool: "set_keyframes",
    args: { fileId: run.call.args.fileId, stylesheet: css },
  });
}

/** A tool run on each page in turn (with its pageId), merged: list_flows over the whole file. */
async function everyPage(run: Run, pages: string[]): Promise<RoomOutcome> {
  const outcomes: RoomOutcome[] = [];
  for (const pageId of pages) {
    const outcome = await onPage(run, pageId, { ...run.call.args, pageId });
    if (outcome.result?.isError) return outcome;
    outcomes.push(outcome);
  }
  return mergeOutcomes(outcomes);
}

/**
 * get_basic_info from the page it targets, with the fonts every page draws with (each page's meta in the shell), so
 * it lists every font in the file. Pages and tokens come with the page room's copy of the shell.
 */
async function basicInfo(run: Run, pageId: string): Promise<RoomOutcome> {
  const outcome = await onPage(run, pageId, run.call.args);
  const info = parsed(outcome.result);
  if (!isRecord(info) || !Array.isArray(info.fontFamilies)) return outcome;
  const fonts = new Set(info.fontFamilies as string[]);
  for (const id of run.order) for (const family of run.outline.pageMeta[id]?.fonts ?? []) fonts.add(family);
  info.fontFamilies = [...fonts];
  return { ...outcome, result: { content: [data(info)] } };
}

/** Stops at 200 matches, so a broad search stays a readable result. */
const FIND_LIMIT = 200;

/** The literal start of a glob, when it has one the search index can filter by (ASCII, as SQLite's LIKE folds case). */
export function globPrefix(pattern: string): string | null {
  const prefix = pattern.split("*")[0] ?? "";
  return prefix && /^[\x20-\x7e]+$/.test(prefix) ? prefix : null;
}

/**
 * find_nodes with no scope: every page, one at a time, in page order, stopping at 200 matches. A search for text
 * alone skips the pages whose text (the shell's search index) can't match; style filters need every page.
 */
async function findEverywhere(run: Run): Promise<RoomOutcome> {
  const args = run.call.args;
  const filters = Array.isArray(args.filters) ? args.filters : [];
  const textValue = typeof args.textValue === "string" ? args.textValue : undefined;
  let pages = run.order;
  const prefix = !filters.length && textValue !== undefined ? globPrefix(textValue) : null;
  if (prefix) {
    const hits = new Set(await run.host.shell.textPages(prefix));
    pages = pages.filter((pageId) => hits.has(pageId));
  }
  const found: unknown[] = [];
  const touched = new Set<string>();
  let header = null as RoomOutcome["header"] | null;
  let truncated = false;
  for (const pageId of pages.length ? pages : run.order.slice(0, 1)) {
    const outcome = await onPage(run, pageId, { ...args, pageId });
    header = outcome.header;
    if (outcome.result?.isError) return outcome;
    const value = parsed(outcome.result) as { nodes?: unknown[]; truncated?: boolean } | undefined;
    for (const node of value?.nodes ?? []) {
      if (found.length === FIND_LIMIT) {
        truncated = true;
        break;
      }
      found.push(node);
    }
    for (const id of outcome.touched) touched.add(id);
    if (truncated || value?.truncated) {
      truncated = true;
      break;
    }
  }
  return {
    header: header ?? text(""),
    touched: [...touched],
    result: {
      content: [
        data({
          nodes: found,
          count: found.length,
          ...(truncated
            ? {
                truncated: true,
                truncatedMessage: "Stopped at the first 200 matches; narrow your filters to see more.",
              }
            : {}),
        }),
      ],
    },
  };
}

// ---- Moves and duplicates between pages ----

/** Where a move goes: its target's page, and where on it. */
function moveTarget(move: Record<string, unknown>, source: string, routing: Routing) {
  const page = (id: string) => routing.pageOf.get(id) ?? routing.fallback;
  const sibling = str(move.before) ?? str(move.after);
  if (sibling) return { pageId: page(sibling), target: { sibling, after: !str(move.before) } as MoveTarget };
  const parent = str(move.parentId) ?? "";
  const index = typeof move.index === "number" ? Math.max(0, Math.floor(move.index)) : undefined;
  const target = (parentId: string | null): MoveTarget => ({ parentId, ...(index !== undefined ? { index } : {}) });
  if (parent === "root") return { pageId: source, target: target(null) };
  const root = rootPage(parent);
  if (root !== null) return { pageId: page(parent), target: target(null) };
  return { pageId: page(parent), target: target(parent) };
}

/**
 * move_nodes: moves within a page run in that page's room; a move to another page writes the target page first,
 * with the same ids, and deletes from the source after (page-ops.ts), so a move cut short leaves a copy rather than
 * nothing, and the same call again finishes it without a second copy.
 */
async function moveNodes(run: Run, routing: Routing): Promise<RoomOutcome> {
  const moves = items(run.call.args.moves);
  const page = (id: string) => routing.pageOf.get(id) ?? routing.fallback;
  // A move between pages cut short last time (target written, source not let go) finishes first.
  const named = moves.map((move) => String(move.nodeId ?? "")).filter(Boolean);
  const pending = named.length
    ? await run.host.shell.pendingMoves(named)
    : new Map<string, { from: string; to: string }>();
  for (const [nodeId, { from, to }] of pending) {
    await run.host.page(from).releaseMove([nodeId]);
    await run.host.shell.clearMoves([nodeId]);
    // The layer is where it went, whatever the shell's index (a second behind) still says.
    routing.pageOf.set(nodeId, to);
  }
  const local = new Map<string, Record<string, unknown>[]>();
  const across: { move: Record<string, unknown>; from: string; to: string; target: MoveTarget }[] = [];
  for (const move of moves) {
    const nodeId = String(move.nodeId ?? "");
    const from = page(nodeId);
    const { pageId: to, target } = moveTarget(move, from, routing);
    if (to === from || rootPage(nodeId)) local.set(from, [...(local.get(from) ?? []), move]);
    else across.push({ move, from, to, target });
  }
  const outcomes: RoomOutcome[] = [];
  for (const pageId of run.order
    .filter((id) => local.has(id))
    .concat([...local.keys()].filter((id) => !run.order.includes(id))))
    outcomes.push(await onPage(run, pageId, { ...run.call.args, moves: local.get(pageId) }));
  if (!across.length) return mergeOutcomes(outcomes);

  const moved: { nodeId: string; parentId: string; index: number }[] = [];
  const errors: { nodeId: string; error: string }[] = [];
  const parents = new Map<string, string[]>();
  const touched: { pageId: string; ids: string[] }[] = [];
  for (const { move, from, to, target } of across) {
    const nodeId = String(move.nodeId ?? "");
    try {
      const nodes = await run.host.page(from).takeForMove(nodeId);
      if (!nodes.length) throw new ToolError(`Node not found: ${nodeId}`);
      await run.host.shell.noteMoves([nodeId], from, to);
      const received = await run.host.page(to).receiveMove(nodes, target);
      const released = await run.host.page(from).releaseMove([nodeId]);
      await run.host.shell.clearMoves([nodeId]);
      moved.push(...received.placed);
      parents.set(received.parent.parentId, received.parent.childIds);
      for (const parent of released.parents) parents.set(parent.parentId, parent.childIds);
      touched.push({ pageId: to, ids: received.roots });
    } catch (error) {
      errors.push({ nodeId, error: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const { pageId, ids } of touched)
    if (ids.length) await run.host.shell.working(run.call.agent, pageId, ids, undefined);
  const crossing: RoomOutcome = {
    header: outcomes[0]?.header ?? (await headerOf(run)),
    touched: [],
    wrote: moved.length > 0,
    result: {
      content: [
        data({
          moves: moved,
          ...(parents.size
            ? { affectedParents: [...parents].map(([parentId, childIds]) => ({ parentId, childIds })) }
            : {}),
          ...(errors.length ? { errors } : {}),
        }),
      ],
    },
  };
  return mergeOutcomes([...outcomes, crossing]);
}

/** The file header, from a read that changes nothing, for answers put together here. */
async function headerOf(run: Run): Promise<RoomOutcome["header"]> {
  const outcome = await run.host.shell.mcp({ ...run.call, tool: "get_tokens", args: {} });
  return outcome.header;
}

/**
 * duplicate_nodes: copies within a page run in its room; a copy onto another page is read from the source as a spec
 * and written into the target by an operation id, so the same copy is never made twice for one call.
 */
async function duplicateNodes(run: Run, routing: Routing): Promise<RoomOutcome> {
  const nodes = items(run.call.args.nodes);
  if (!nodes.length) throw new ToolError("No node IDs provided");
  const page = (id: string) => routing.pageOf.get(id) ?? routing.fallback;
  const crossing = nodes.some((node) => {
    const parent = str(node.parentId);
    return parent !== null && page(parent) !== page(String(node.id ?? ""));
  });
  const sources = new Set(nodes.map((node) => page(String(node.id ?? ""))));
  if (!crossing && sources.size === 1) return onPage(run, [...sources][0] as string, run.call.args);
  if (!crossing) {
    const outcomes: RoomOutcome[] = [];
    for (const pageId of run.order.filter((id) => sources.has(id)))
      outcomes.push(
        await onPage(run, pageId, {
          ...run.call.args,
          nodes: nodes.filter((node) => page(String(node.id ?? "")) === pageId),
        }),
      );
    return mergeOutcomes(outcomes);
  }
  // Mixed or crossing: every copy goes one at a time, so the result keeps the order they were asked for.
  const opBase = crypto.randomUUID();
  const duplicated: Record<string, unknown>[] = [];
  let header: RoomOutcome["header"] | null = null;
  for (const [i, node] of nodes.entries()) {
    const id = String(node.id ?? "");
    const parent = str(node.parentId);
    const from = page(id);
    const to = parent ? page(parent) : from;
    if (to === from) {
      const outcome = await onPage(run, from, { ...run.call.args, nodes: [node] });
      header = outcome.header;
      if (outcome.result?.isError) return outcome;
      const value = parsed(outcome.result) as { duplicatedNodes?: Record<string, unknown>[] } | undefined;
      duplicated.push(...(value?.duplicatedNodes ?? []));
      continue;
    }
    // A room's refusal (not found, inside an instance, a parent that can't hold children) reads as the tool's own.
    const said = (error: unknown) => {
      throw new ToolError(error instanceof Error ? error.message : String(error));
    };
    const copy = await run.host.page(from).copyForDuplicate(id).catch(said);
    const made = await run.host
      .page(to)
      .receiveDuplicate(
        `${opBase}:${i}`,
        { spec: copy.spec, sourceId: id },
        parent && !rootPage(parent) ? parent : null,
      )
      .catch(said);
    const descendantIdMap: Record<string, string> = {};
    copy.subtree.slice(1).forEach((original, at) => {
      const clone = made.subtree[at + 1];
      if (clone) descendantIdMap[original] = clone;
    });
    duplicated.push({ ...made.entry, descendantIdMap });
    await run.host.shell.working(run.call.agent, to, [made.newId], undefined);
  }
  return {
    header: header ?? (await headerOf(run)),
    touched: [],
    wrote: true,
    result: { content: [data({ duplicatedNodes: duplicated })] },
  };
}

// ---- Comments ----

/**
 * The comment tools' page names and pinned nodes in a file: the pages from the shell, each pinned node read in
 * the room of the page the shell says it is on, one page at a time.
 */
export async function pagedCommentContext(
  host: PagedHost & { commentContext(pageId: string, nodeIds: string[]): Promise<CommentRead> },
  nodeIds: string[],
  agent?: Agent,
): Promise<{ pages: { id: string; name: string }[]; nodes: CommentRead["nodes"] }> {
  const outline = await host.shell.outline();
  const order = outline.pages.map((page) => page.id);
  const pages = outline.pages.map((page) => ({ id: page.id, name: page.name }));
  const nodes: CommentRead["nodes"] = {};
  if (!nodeIds.length) return { pages, nodes };
  const routing = await routeCall(nodeIds, {}, { pages: order, focus: null, locate: (ids) => host.shell.locate(ids) });
  const byPage = new Map<string, string[]>();
  for (const id of nodeIds) {
    const pageId = routing.pageOf.get(id) ?? routing.fallback;
    byPage.set(pageId, [...(byPage.get(pageId) ?? []), id]);
  }
  for (const pageId of pagesOf(routing, order)) {
    const ids = byPage.get(pageId);
    if (!ids?.length) continue;
    const read = await host.commentContext(pageId, ids);
    Object.assign(nodes, read.nodes);
    if (agent && read.touched.length) await host.shell.working(agent, pageId, read.touched, undefined);
  }
  return { pages, nodes };
}

export type CommentRead = {
  nodes: Record<string, { id: string; name: string; component: string } | null>;
  touched: string[];
};
