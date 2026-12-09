import { ICON_SETS, type IconSetId, iconSvg, isIconSet } from "@straye/doc";
import {
  buildIndex,
  type IconHit,
  type IconIndex,
  iconByName,
  loadIconSet,
  nearNames,
  searchIcons,
} from "../../icons/search";
import { data, ToolError, type ToolResult } from "./results";
import type { ToolDefinition } from "./tool-definitions";

// Tools for the built-in icon library (src/lib/icons): search_icons finds icons by name and meaning,
// insert_icon places one as an editable SVG layer, coloured by CSS color (a token or a literal) so the editor's copy
// as code can use the icon package's React component. Same style as the core tools: snake_case, JSON results.

const SCHEMA = "https://json-schema.org/draft/2020-12/schema";
const FILE_ID = { type: "string", description: "Which file to act on (its ID, as list_files or open_file give it)." };
const SET = {
  type: "string",
  enum: Object.keys(ICON_SETS),
  description:
    'Optional. "lucide" (default, ISC licence), "hugeicons" (Hugeicons free set), "tabler" (Tabler Icons) or "reicon" (Reicon outline, drawn filled, so no stroke width); all but Lucide are MIT.',
};

export const ICON_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "search_icons",
    description:
      "Search the built-in icon library: Lucide, the free Hugeicons set, Tabler Icons or Reicon. Matches icon names and each icon's search words (\"magnifying glass\" finds search), best first.\n- Returns each icon's name (what insert_icon takes), its set, its React component (from lucide-react, @tabler/icons-react or reicon-react, or HugeiconsIcon with @hugeicons/core-free-icons) and tags.\n- An empty query lists icons alphabetically; page with offset.\n- includeSvg adds each icon's markup at 24 px.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        query: { type: "string", description: 'What the icon is or shows, e.g. "arrow right", "settings", "home".' },
        set: SET,
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Optional. Icons to return (default 20)." },
        offset: { type: "integer", minimum: 0, description: "Optional. Skip this many results first." },
        includeSvg: { type: "boolean", description: "Optional. Include each icon's SVG markup." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "insert_icon",
    description:
      "Insert an icon from the built-in library as an SVG layer, by its name from search_icons.\n- parentId is a frame, or a page root (root_node_<pageId>) for the canvas. Omit it for the page the user is viewing.\n- In a flex frame the icon joins the flow at index (the end by default); elsewhere it is placed at x and y, relative to the parent (or the canvas, where it defaults to an empty spot).\n- color is CSS: a design token like var(--color-primary), or a literal; the icon draws in currentColor, so update_styles on color recolours it later. Defaults to the text colour it sits in.\n- Unedited icons copy as the icon package's React component in get_jsx and the editor's copy as code.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        name: { type: "string", description: 'The icon\'s name, e.g. "arrow-right".' },
        set: SET,
        parentId: { type: "string", description: "Optional. The frame or page root to put it in." },
        index: { type: "integer", minimum: 0, description: "Optional. Position among a flex parent's children." },
        x: { type: "number", description: "Optional. Left, in px, when placed." },
        y: { type: "number", description: "Optional. Top, in px, when placed." },
        size: {
          type: "number",
          minimum: 8,
          maximum: 512,
          description: "Optional. Width and height in px (default 24).",
        },
        strokeWidth: {
          type: "number",
          minimum: 0.25,
          maximum: 4,
          description:
            "Optional. Stroke width on the 24 px grid (default 2 for Lucide and Tabler, 1.5 for Hugeicons; Reicon ignores it).",
        },
        color: { type: "string", description: "Optional. CSS colour, e.g. var(--color-primary) or #111111." },
        layerName: { type: "string", description: "Optional layer name. Defaults to the icon's name." },
        fileId: FILE_ID,
      },
      required: ["name", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
];

const indexes = new Map<IconSetId, Promise<IconIndex>>();

/** A set's search index, built once per isolate. */
export function iconIndex(set: IconSetId): Promise<IconIndex> {
  let index = indexes.get(set);
  if (!index) {
    index = loadIconSet(set).then(buildIndex);
    indexes.set(set, index);
  }
  return index;
}

const setOf = (value: unknown): IconSetId => (isIconSet(value) ? value : "lucide");

export async function searchIconsTool(args: Record<string, unknown>): Promise<ToolResult> {
  const set = setOf(args.set);
  const index = await iconIndex(set);
  const query = String(args.query ?? "");
  const limit = typeof args.limit === "number" ? args.limit : 20;
  const offset = typeof args.offset === "number" ? args.offset : 0;
  const { hits, total } = searchIcons(index, query, { limit, offset });
  return {
    content: [
      data({
        set,
        license: index.data.license,
        package: index.data.package,
        query,
        total,
        icons: hits.map((hit) => ({
          name: hit.name,
          set: hit.set,
          component: hit.component,
          tags: hit.tags.slice(0, 8),
          ...(args.includeSvg === true
            ? {
                svg: iconSvg(hit.body, {
                  size: 24,
                  strokeWidth: index.data.strokeWidth,
                  filled: ICON_SETS[set].filled,
                }),
              }
            : {}),
        })),
        ...(offset + hits.length < total ? { nextOffset: offset + hits.length } : {}),
      }),
    ],
  };
}

/** The icon insert_icon names, or a ToolError saying which names are close. */
export async function resolveIcon(args: Record<string, unknown>): Promise<IconHit> {
  const set = setOf(args.set);
  const index = await iconIndex(set);
  const name = String(args.name ?? "").trim();
  const hit = iconByName(index, name);
  if (hit) return hit;
  const near = nearNames(index, name);
  throw new ToolError(
    `Icon not found in ${ICON_SETS[set].label}: "${name}".${near.length ? ` Close names: ${near.join(", ")}.` : ""} Use search_icons to find icon names.`,
  );
}
