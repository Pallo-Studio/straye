// The tools Straye's MCP server lists: their names, input schemas (JSON Schema, checked by validate.ts before a call
// runs), annotations and the descriptions agents read to decide what to call. The core file, page, node, style,
// text, token, comment and export tools are defined here; components, prototyping, breakpoints, icons and SEO each
// have their own definitions file, spread in at the end. Images come from https and data: URLs only, since the server
// is remote and cannot read local files, and there is no image generation. Tools annotated readOnlyHint are the only
// ones a viewer's access key may call.

import { ANIMATION_TOOL_DEFINITIONS } from "./animation-tool-definitions";
import { BREAKPOINT_TOOL_DEFINITIONS } from "./breakpoint-tool-definitions";
import { COMPONENT_TOOL_DEFINITIONS } from "./component-tool-definitions";
import { EMBED_TOOL_DEFINITIONS } from "./embed-tool-definitions";
import { ICON_TOOL_DEFINITIONS } from "./icon-tools";
import { PROTOTYPE_TOOL_DEFINITIONS } from "./prototype-tool-definitions";
import { SEO_TOOL_DEFINITIONS } from "./seo-tool-definitions";

export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; consequentialHint?: boolean };
};

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "open_file",
    description:
      "Make a Straye file the one this session works in, by ID or link, and answer with the same overview get_basic_info gives.\n- pageId only takes effect when the file was closed; for a file that is already open the user's current page is kept.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        fileId: {
          type: "string",
          minLength: 1,
          description: "The file to open: a bare file ID, a /file/<id> path, or a full file link.",
        },
        pageId: {
          description:
            "Optional. The page to land on when the file opens. It has no effect when the file is already open, so the user is never moved off the page they are looking at. A /file/<id>/<pageId> link given as fileId sets it too.",
          type: "string",
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "list_files",
    description:
      "Find files to work in. Files the user currently has open come first, followed by files recently used in their active team. Files from outside the active team come back without timestamps.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        limit: {
          description: "How many files to return, newest updatedAt first. Defaults to 50.",
          type: "integer",
          minimum: 1,
          maximum: 200,
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "create_file",
    description:
      "Make a new, empty Straye file (or a copy of an existing one) in the user's active team. Answers with its ID; open it with open_file before working in it.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        cloneFileId: {
          description: "Optional. Copy this file instead of starting empty.",
          type: "string",
        },
        name: {
          description: "Optional. What to call the new file.",
          type: "string",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "create_page",
    description:
      "Add a page to the file. Answers with the new pageId, which you then pass to page-aware tools to work there.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        name: {
          description: 'Optional. The page\'s name in the page list. When left out it is named "Page N".',
          type: "string",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "rename_pages",
    description:
      "Give pages new names in the page list, several at once if needed. Renaming never changes the page the user is viewing.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        updates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              pageId: {
                type: "string",
                description: "The page to rename (get_basic_info lists page IDs).",
              },
              name: {
                type: "string",
                description: "Its new name in the page list.",
              },
            },
            required: ["pageId", "name"],
            additionalProperties: false,
          },
          description: "One entry per page: its ID and the name to give it.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["updates", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "get_basic_info",
    description:
      "Start here. An overview of a file: its name, the current page and its node count, every artboard with its size, the font families in use and a short list of design tokens.\n- Leave out fileId for the file the user has in front of them, and pageId for the page they are viewing.\n- pages lists all pages; isActive marks the user's page. The user controls it and may switch while you work. To work elsewhere without moving them, pass a pageId to the page-aware tools (create_artboard, export, get_basic_info). Tools taking a nodeId work wherever that node lives.\n- worldX and worldY give each artboard's position on the canvas. Position and size are null when they come from layout (fit-content, flex children) on a page that has not been measured, which happens when the page is not the active one.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        pageId: {
          description:
            "Optional. The page to work on. Defaults to the page the user is viewing, which can change between calls, so pass it explicitly when you know it.",
          type: "string",
        },
        fileId: {
          description: "Optional. Which file to act on. Defaults to the file the user is looking at.",
          type: "string",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_selection",
    description:
      "See what the user has selected: for each selected node its ID, name, component type, size and the artboard it sits in. Without fileId, reads the file the user is looking at.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        fileId: {
          description: "Optional. Which file to act on. Defaults to the file the user is looking at.",
          type: "string",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_node_info",
    description:
      "Everything about one node: its size, whether it is visible or locked, its parent and child IDs, the text of a Text node, and both its canvas position (worldX, worldY) and its position inside its parent (x, y).\n- Position and size fields are null when layout decides them (fit-content, flex children) and the page has not been measured, i.e. it is not the active page.\n- For an image fill call get_fill_image; for an SVG's drawing call get_jsx.\n- Fails when there is no node with that ID.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodeId: {
          type: "string",
          description: "The node to describe.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodeId", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_children",
    description:
      "List a node's immediate children (at most 100 per call), each with its ID, name, component type, its own child count, and its position on the canvas (worldX, worldY) and within the parent (x, y).\n- Positions are null when layout decides them (fit-content, flex children) and the page is not measured because it is not the active one.\n- Fails when there is no node with that ID.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodeId: {
          type: "string",
          description: "The node whose children to list.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodeId", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_screenshot",
    description:
      "Render one node to an image and return it as base64 data, shrunk as needed (to about 2000px on the longest side) so it fits within API limits. Scale 1, the default, is enough to judge layout, spacing and colour; use 2 only to read small type or check fine detail. For a sharper look at one area, screenshot a child node rather than the whole artboard. Page roots cannot be captured; capture an artboard. CSS animations show at their poster time (their end state unless set_animation gave one), or every one at `time` when you pass it.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodeId: {
          type: "string",
          description: "The node to render.",
        },
        scale: {
          description:
            "Optional. 1 (default) for general checks of layout and look; 2 to read small text or see fine detail.",
          type: "number",
        },
        time: {
          description:
            "Optional. Milliseconds into the layers' CSS animations to capture: every animation seeks to that moment instead of its poster time.",
          type: "number",
          minimum: 0,
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodeId", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_jsx",
    description:
      "Turn a node and everything inside it into JSX. Styling comes either as Tailwind classes (the default) or as inline style objects.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodeId: {
          type: "string",
          description: "The node to convert.",
        },
        format: {
          description:
            'Optional. "tailwind" (default): Tailwind classes, falling back to inline styles for anything Tailwind cannot express. "inline-styles": inline styles only.',
          type: "string",
          enum: ["tailwind", "inline-styles"],
        },
        responsive: {
          description:
            "Optional, default false (the node as drawn, at its own width). For a page design with breakpoints, called on the base or any of its breakpoints: produce a single component covering every width, with each breakpoint's differences in media queries (Tailwind max-* and min-* variants, or a stylesheet when format is inline-styles).",
          type: "boolean",
        },
        metadata: {
          description:
            'Optional. Wrap the markup as a page component together with the head from the page\'s SEO settings (set_page_seo). "next": a Next.js page module exporting metadata and viewport. "tanstack": a TanStack Start route with a head option.',
          type: "string",
          enum: ["next", "tanstack"],
        },
        animationOutput: {
          description:
            'Optional. How layers\' animations (set_animation) come out. "css" (default): the animation longhands (Tailwind animate-[...] classes) plus the keyframes they play, as a stylesheet constant (Tailwind: an animations.css block), with :hover rules and an in-view snippet for those triggers. "motion": motion elements from Motion ("motion/react") with keyframe arrays and transitions; a layer Motion cannot express stays CSS, with a comment saying why.',
          type: "string",
          enum: ["css", "motion"],
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodeId", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_tree_summary",
    description:
      "A cheap, compact outline of a node's subtree: one indented line per node with its component type, name, ID and size. A size shows as '?' when layout decides it and the node has not been measured. Reach for this to get your bearings before reading individual nodes or calling get_jsx. Output stops at 1000 nodes. Fails when there is no node with that ID.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodeId: {
          type: "string",
          description: "The node at the top of the outline.",
        },
        depth: {
          description:
            "Optional. How many levels to descend: 3 by default, 10 at most. Deeper nodes are summarised as a count of their children.",
          type: "number",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodeId", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_computed_styles",
    description:
      "Read the final CSS of one or more nodes in one call, as a map from node ID to a CSSProperties-style object (null for an ID that does not exist).\n- Shader fills (the @paper-design/shaders family: mesh gradient, grain gradient and others) are also reported under shader, as JSON.\n- Video fills are also reported under video, as JSON with src, poster, fit, loop, muted, autoplay, speed and start.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodeIds: {
          type: "array",
          items: {
            type: "string",
          },
          description: "The nodes to read styles from.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodeIds", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_fill_image",
    description:
      "Get the picture behind a node's image fill as base64 JPEG, downscaled when large so it stays within API limits. The metadata carries the original image URL for when you need it at full quality. Fails when the node does not exist; answers with a short message instead when the node has no image fill or is an SVG (read SVGs with get_jsx).",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodeId: {
          type: "string",
          description: "The node with the image fill.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodeId", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "find_nodes",
    description:
      'Search for nodes by their computed styles, their text, or both, typically to find every place a token, a raw value or a piece of copy is used before changing them all. Scope: the whole file (every page) by default; pageId narrows to one page, nodeId to one subtree, and nodeId wins when both are given. Pass `filters`, `textValue`, or both; all conditions must hold.\n- `filters`: a list of `{ styleName, styleValue }` conditions, all of which must match. Values can be literals ("#ff0000", "16px") or tokens ("--color-primary"). Either field takes "*" wildcards, and leaving one out matches anything. Colours compare by what they render as, and searching a raw colour also finds properties bound to a token that resolves to it (reported as `var(--token)`), which makes it easy to move hard-coded colours onto a token.\n- `textValue`: matches the content of Text nodes, ignoring case; "*" wildcards, with the pattern covering the whole text ("Submit", "Get *", "*started*").\nResults give each node\'s ID, name and component, plus `matched`: the conditions it met. When a colour or token sits inside a longer value such as a gradient or border, `styleValue` there is just the matching part. Stops at 200 matches.',
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        pageId: {
          description:
            "Optional. Limit the search to this page. With neither pageId nor nodeId, every page is searched (get_basic_info lists pages).",
          type: "string",
        },
        nodeId: {
          description: "Optional. Limit the search to this node and its descendants. Overrides pageId.",
          type: "string",
        },
        textValue: {
          description:
            'Optional. Text to look for in Text nodes, case-insensitive. "*" is a wildcard and the pattern must cover the whole text ("foo*", "*foo*", "foo*bar"). Combined with `filters` when both are given.',
          type: "string",
        },
        filters: {
          description:
            "Optional. Style conditions; a node is returned only if it meets all of them (and `textValue`, when set).",
          minItems: 1,
          type: "array",
          items: {
            type: "object",
            properties: {
              styleName: {
                description:
                  'The CSS property, such as "background-color" or "fontSize", with "*" wildcards allowed ("border-*"). Leave out to accept any property.',
                type: "string",
              },
              styleValue: {
                description:
                  'The value to look for: a literal ("#ff0000", "16px") or a token ("--color-primary" or "var(--color-primary)"), with "*" wildcards allowed. Colours compare by rendered value, so "#ccc" matches "rgb(204, 204, 204)", and a literal colour also matches token-bound properties whose token resolves to it (reported as the var() reference). Leave out to accept any value.',
                type: "string",
              },
            },
            additionalProperties: false,
          },
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "list_comment_threads",
    description:
      'Get an overview of the discussion in the open file. Each comment thread is pinned to a node and holds a first message, any replies (each with its own author) and a status of "open" or "resolved". By default only open threads come back, as short summaries; call get_comment_thread for the full conversation. Narrow by page, node, status, author or text, and sort and page through the results. Where a user ID is asked for, "current-user" means the signed-in user. Deleted threads and messages never appear. When you have dealt with a thread\'s feedback as asked, resolve it with set_comment_thread_status.',
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        pageId: {
          description: "Optional. Only threads on this page. Leave out for every page.",
          type: "string",
        },
        currentPageOnly: {
          description:
            "Optional. When true, only threads on the page currently open. Has no effect when pageId is given.",
          type: "boolean",
        },
        nodeId: {
          description: "Optional. Only threads pinned to this node.",
          type: "string",
        },
        status: {
          description:
            'Optional. "open" (default) lists the unresolved threads, the ones that still need doing; "resolved" lists finished ones; "all" lists both.',
          type: "string",
          enum: ["open", "resolved", "all"],
        },
        search: {
          description:
            "Optional. Text to look for, case-insensitive, in author display names and visible message text.",
          type: "string",
        },
        searchScope: {
          description:
            'Optional. Whether search looks at just the first visible message of a thread ("first-message") or at every visible message ("all-messages", the default).',
          type: "string",
          enum: ["first-message", "all-messages"],
        },
        participantUserId: {
          description:
            'Optional. Only threads in which this user has written a visible message, as starter or replier. "current-user" is the signed-in user you are working for; for anyone else take the authorUserId from earlier results, and never make an ID up.',
          type: "string",
        },
        threadAuthorUserId: {
          description:
            'Optional. Only threads this user started; replying does not count (participantUserId covers that). "current-user" is the signed-in user you are working for; for anyone else take the authorUserId from earlier results, and never make an ID up.',
          type: "string",
        },
        sortField: {
          description: 'Optional. What to sort by. "page" (default) follows the order of the comments panel.',
          type: "string",
          enum: ["page", "createdAt", "updatedAt"],
        },
        sortDirection: {
          description: 'Optional. "asc" (default) or "desc".',
          type: "string",
          enum: ["asc", "desc"],
        },
        limit: {
          description: "Optional. The most threads to return. Defaults to 50.",
          type: "integer",
          minimum: 1,
          maximum: 200,
        },
        offset: {
          description: "Optional. How many matching threads to skip, for paging. Defaults to 0.",
          type: "integer",
          minimum: 0,
          maximum: 9007199254740991,
        },
        previewLength: {
          description: "Optional. How many characters of each first message to include. Defaults to 240.",
          type: "integer",
          minimum: 20,
          maximum: 1000,
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_comment_thread",
    description:
      "Read one comment thread in full, whatever its status: every visible message and reply, reactions, attachments, status, and the page and node it is pinned to. Use list_comment_threads to find the commentThreadId if you do not have it. Deleted threads and messages never appear.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        commentThreadId: {
          type: "string",
          minLength: 1,
          description: "The thread to read.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["commentThreadId", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "list_comment_thread_authors",
    description:
      "Everyone who has started a thread or written a visible message in the open file: user ID, display name, how much they have posted and when they were last active. Use it to turn a person's name into the userId that list_comment_threads filters (participantUserId, threadAuthorUserId) expect. Deleted threads and messages are not counted.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        pageId: {
          description: "Optional. Count only activity on this page. Leave out for every page.",
          type: "string",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "set_comment_thread_status",
    description:
      'Mark a comment thread "resolved" or "open". Resolving is how you sign off feedback once the design fully addresses it; reopen a thread when it turns out more work is needed. Find the commentThreadId with list_comment_threads or get_comment_thread.',
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        commentThreadId: {
          type: "string",
          minLength: 1,
          description: "The thread to change.",
        },
        status: {
          type: "string",
          enum: ["open", "resolved"],
          description: 'The status to set: "resolved" once the feedback has been fully dealt with, "open" to reopen.',
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["commentThreadId", "status", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "get_font_family_info",
    description:
      "Check whether font families can be used, and list every weight and style each one has. Looks in Google Fonts, the fonts the team has uploaded, web-safe fonts and generic CSS families (system-ui, sans-serif, serif and so on).",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        familyNames: {
          type: "array",
          items: {
            type: "string",
          },
          description: "The font family names to check.",
        },
      },
      required: ["familyNames"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_guide",
    description:
      'Fetch one of the built-in guides. Read "straye-guide" before anything else in a session: it covers how to work well with these tools. The other topics are "mobile-status-bar", "figma-import" and "rive-spline".',
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        topic: {
          type: "string",
          description:
            'Which guide to fetch:\n"straye-guide": how to use the Straye tools well, from first look to review and hand-off\n"mobile-status-bar": ready-made status bar markup for mobile artboards\n"figma-import": how to carry a Figma design over into Straye\n"rive-spline": how to build Rive and Spline content with their own MCP servers and place it here',
        },
      },
      required: ["topic"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "export",
    description:
      'Save nodes as image or video files. Keep the default export settings unless the user asks for something else.\n- type "video" records the node playing: shader and video fills, and CSS animations (set_animation) stepped frame by frame from their start, 30 frames a second. mp4 is opaque on the page background, webm keeps transparency, gif loops forever on the page background (best kept short and small).',
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        pageId: {
          description:
            "Optional. The page to work on. Defaults to the page the user is viewing, which can change between calls, so pass it explicitly when you know it.",
          type: "string",
        },
        type: {
          description: 'Optional. "image" (default) or "video".',
          type: "string",
          enum: ["image", "video"],
        },
        nodes: {
          anyOf: [
            {
              type: "string",
              const: "nodes-with-exports-only",
              description:
                "Export every node on the page that already carries export settings: the page given by pageId, or else the page the user is viewing. Not used when you list node IDs yourself.",
            },
            {
              type: "object",
              propertyNames: {
                type: "string",
              },
              additionalProperties: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    format: {
                      type: "string",
                      enum: ["avif", "gif", "jpg", "mp4", "pdf", "png", "svg", "webm", "webp"],
                      description:
                        'File format. "svg" works only for SVG nodes. Video comes as "mp4" (opaque, on the page background), "webm" (with transparency) or "gif" (looping, on the page background).',
                    },
                    scale: {
                      type: "string",
                      pattern: "^\\d+(\\.\\d+)?(x|w|h|p)$",
                      description:
                        'Output size: a number plus a unit. "x" multiplies ("0.5x", "1x", "2x"), "p" sets the shorter side in pixels ("720p", "1440p"), "w" sets the width ("512w") and "h" the height ("512h").',
                    },
                    durationSeconds: {
                      description: 'Length of the video in seconds, for type "video" only.',
                      default: 10,
                      type: "number",
                      minimum: 1,
                      maximum: 300,
                    },
                    pdfQuality: {
                      description: 'Quality of images embedded in a PDF, for format "pdf" only.',
                      default: "high",
                      type: "string",
                      enum: ["low", "medium", "high"],
                    },
                    pdfResampling: {
                      description:
                        'How images in a PDF are resampled when resized, for format "pdf" only: "detailed" keeps fine detail (Lanczos), "basic" makes smaller files (Hamming).',
                      default: "detailed",
                      type: "string",
                      enum: ["detailed", "basic"],
                    },
                  },
                  required: ["format", "scale"],
                  additionalProperties: false,
                },
                description:
                  "Export settings to use for this node in place of its defaults. An empty array `[]` exports it with its default settings.",
              },
              description: "The nodes to export, keyed by node ID.",
            },
          ],
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodes", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "export_combined_pdf",
    description:
      'Put several nodes into one PDF, a page each, ordered by where they sit on the canvas (top to bottom, then left to right). Choose this over "export" when the user wants a single document rather than one file per node. Quality and resampling follow the strongest PDF settings found among the nodes\' own export settings.',
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodeIds: {
          minItems: 1,
          type: "array",
          items: {
            type: "string",
          },
          description:
            "The nodes to include, one PDF page each; they are ordered top to bottom, then left to right, by canvas position.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodeIds", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "write_html",
    description:
      'Turn HTML into design layers, either inside a node or in place of it.\n\nWork in small steps. The user watches the canvas update live, so each call should add a single visual piece (a header, one list row, a button group, a block of copy) and something new should appear every few seconds. Even a simple card is several calls: the shell and header, then each row, then the footer. For repeated items, add the container first, then each item in its own call, or build one and copy it with duplicate_nodes.\n\nTo reuse existing layers, clone them instead of rewriting them: `<x-straye-clone node-id="A-01" style="..." />` copies that node\'s subtree into the new markup, with the given styles applied on top.\n\nWhat the HTML may contain:\n- Styles go inline in style="...". Use the file\'s design tokens as CSS variables where they exist.\n- Layout: flex is the main tool, with padding and gap for spacing. CSS grid works for true grids (page columns, card grids): grid-template-columns and -rows with fr, px, auto, minmax() and repeat() including auto-fill and auto-fit, gap, justify-items, align-items, and grid-column, grid-row or grid-area on children (spans, start and end lines, named areas). Absolute positioning works and suits decorative pieces, but do not lay one absolute element over a whole artboard, as it stops the cursor reaching what is under it.\n- Not supported: margin, display: inline and HTML tables. display: block is fine for simple leaves such as text or a shape, not for containers. Everything is border-box.\n- Colours in any CSS syntax (hex, rgb/rgba, hsl/hsla, oklch, oklab and so on). Any Google Font or installed font can be named in font-family.\n- Text: a paragraph with inline formatting stays one text layer, e.g. <p>We build <strong>fast</strong> sites. <a href="/about">Meet the team</a></p>. Inline tags: b, strong, i, em, u, s, mark, and span with a style for a word\'s font, weight, size, colour (tokens as var(--name)), letter spacing, case, decoration or highlight; a makes a link, and data-link-node="<frameId>" points it at a frame in the file. Use <pre> or white-space: pre for code and indented text, and keep a code snippet to one element in one colour.\n- Icons: SVG or images, never emoji.\n- Name layers with the layer-name attribute, e.g. <div layer-name="Hero">.\n- Images: https URLs or data: URLs, in <img src> or background-image. data: URLs are uploaded and saved with the file. Local file paths cannot be reached, as the server is remote.\n- Other screen sizes: add breakpoints to the page design (create_breakpoint, then set_breakpoint_overrides) instead of copying it at another width.',
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        html: {
          type: "string",
          description: "The markup to turn into layers: standard HTML elements styled inline.",
        },
        targetNodeId: {
          type: "string",
          description:
            'The node to write into. With "insert-children" the new layers become its children; with "replace" it is removed and the new layers take its place.',
        },
        mode: {
          type: "string",
          enum: ["insert-children", "replace"],
          description:
            '"insert-children": add the layers inside the target node. "replace": swap the target node for the layers.',
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["html", "targetNodeId", "mode", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "create_artboard",
    description:
      'Add an artboard, a top-level frame, to the canvas, and get back its node ID to fill with write_html in insert-children mode.\n- Size and look come from styles. Artboards are flex columns unless you say otherwise (`display: "flex", flexDirection: "column"`).\n- It is put in a free area of the canvas automatically.\n- It goes on the page the user is viewing unless you pass pageId.\n\nWhen the user gives no size, use one of these:\n  - **Desktop**: 1440 x 900px\n  - **Tablet**: 768 x 1024px\n  - **Mobile**: 390 x 844px, with a status bar across the top. Paste the one from `get_guide({ topic: "mobile-status-bar" })` rather than drawing your own.\n\nThe device height is only a starting point that shows how much fits above the fold. If content ends up cut off, set the artboard to `height: "fit-content"` with update_styles rather than trying another fixed height.',
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        pageId: {
          description:
            "Optional. The page to work on. Defaults to the page the user is viewing, which can change between calls, so pass it explicitly when you know it.",
          type: "string",
        },
        name: {
          type: "string",
          description: "The artboard's name in the layer tree.",
        },
        styles: {
          type: "object",
          properties: {
            width: {
              type: "string",
              description: 'Artboard width in whole pixels, e.g. "1440px".',
            },
            height: {
              type: "string",
              description: 'Artboard height in whole pixels, e.g. "900px".',
            },
          },
          required: ["width", "height"],
          additionalProperties: {
            anyOf: [
              {
                type: "string",
              },
              {
                type: "number",
              },
            ],
          },
          description:
            'The artboard\'s CSS as a JSON object with camelCase keys. width and height are required, in whole pixels. If you position artboards yourself, keep 80px between them so they do not overlap.\nExample: {"display": "flex", "flexDirection": "column", "width": "1440px", "height": "900px", "backgroundColor": "#f5f5f5", "padding": "20px"}',
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["name", "styles", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "delete_nodes",
    description:
      "Remove nodes, and everything inside them, from the design.\nIMPORTANT: if you are deleting a node because you believe it ended up under the wrong parent, check with get_node_info first.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodeIds: {
          type: "array",
          items: {
            type: "string",
          },
          description: "The nodes to remove.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodeIds", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
      consequentialHint: true,
    },
  },
  {
    name: "set_text_content",
    description:
      'Change what Text nodes say, several at once if needed. Works only on nodes whose component type is "Text"; when only the words change this is cheaper than rewriting them with write_html in replace mode.\n- Plain textContent keeps the styling of words that survive, and each new line inherits the styling of the line it replaces (the style of its first word, a link over it, its list format), so lists remain lists.\n- For mixed formatting (a bold word, a word in a token colour, an inline link), pass runs instead, e.g. [{ "text": "We build " }, { "text": "fast", "styles": { "fontWeight": "700" } }, { "text": "Meet the team", "link": { "href": "/about" } }].\n- Styles a run can set: fontFamily, fontWeight, fontStyle, fontSize, color (a token as var(--name)), letterSpacing, textDecorationLine, textDecorationStyle, textDecorationColor, textTransform and backgroundColor (a highlight).\n- A link takes href, or nodeId to point at a frame in the file, and target "_blank" to open in a new tab. Links are not styled automatically, so give them textDecorationLine underline (what the editor\'s Ctrl K does) unless the design marks links some other way.\n- get_computed_styles shows a formatted text\'s runs under runs.',
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        updates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              nodeId: {
                type: "string",
                description: "The Text node to change.",
              },
              textContent: {
                type: "string",
                description: "The new text, unformatted.",
              },
              runs: {
                type: "array",
                description:
                  'Formatted text, used instead of textContent: a list of runs, each a piece of text with optional styles (applied over the layer\'s own) and an optional link.\n- Lists: a "\\n" run with block {"list":"bullet"} (or "ordered", with indent 1 to 4 for nesting) turns the paragraph it closes into a list item. To format the final paragraph, end with an empty run that carries the block ({"text":"","block":{...}}).\n- A "\\n" run with soft: true breaks the line without starting a new paragraph or list item.',
                items: {
                  type: "object",
                  properties: {
                    text: { type: "string" },
                    styles: { type: "object", additionalProperties: { type: "string" } },
                    link: {
                      type: "object",
                      properties: {
                        href: { type: "string" },
                        nodeId: { type: "string" },
                        target: { type: "string", enum: ["_blank"] },
                        rel: { type: "string" },
                      },
                      additionalProperties: false,
                    },
                    block: {
                      type: "object",
                      properties: {
                        list: { type: "string", enum: ["bullet", "ordered"] },
                        indent: { type: "integer", minimum: 0, maximum: 4 },
                      },
                      required: ["list"],
                      additionalProperties: false,
                    },
                    soft: { type: "boolean" },
                  },
                  required: ["text"],
                  additionalProperties: false,
                },
              },
            },
            required: ["nodeId"],
            additionalProperties: false,
          },
          description: "One entry per Text node: its ID and the new text.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["updates", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "boolean_nodes",
    description:
      "Combine vector layers with a boolean operation, or flatten layers into a single path. Works on SVG nodes, rectangles (ellipses too, i.e. borderRadius: 50%), frames, and text (converted to outlines from its font first). Curves are kept as curves, and holes survive.\n- union, subtract, intersect, exclude: build a live boolean group from two or more layers, which may come from any frames on the page. The group is inserted in the parent of the topmost layer (by layer order), just above it, and every layer stays where it was on the canvas. The children stay editable: move or resize them with update_styles and the result updates. The group is an SVG node holding the combined shape, so get_jsx, export and screenshots all show the result. subtract cuts every higher layer out of the lowest one. Given only existing boolean groups, the operation switches them to the new one.\n- flatten: turns boolean groups into plain paths (dropping their children) and any other layers into one path of what they draw, merging several into one; a lone text layer becomes its outlines.\nLayers laid out in a flex frame's flow have no fixed position to combine from, so make them position absolute first. Answers with the IDs of the resulting nodes.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodeIds: {
          type: "array",
          items: { type: "string" },
          description:
            "The layers to combine, all with the same parent; or the boolean groups to switch to another operation or flatten.",
        },
        operation: {
          type: "string",
          enum: ["union", "subtract", "intersect", "exclude", "flatten"],
          description: "Which boolean operation to apply, or flatten.",
        },
        name: {
          type: "string",
          description: "Optional. Layer name for the resulting group or path. Defaults to the name of the operation.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodeIds", "operation", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "rename_nodes",
    description: "Give layers new names in the layer tree, several at once if needed. Names are cut to 50 characters.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        updates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              nodeId: {
                type: "string",
                description: "The layer to rename.",
              },
              name: {
                type: "string",
                description: "Its new name in the layer tree.",
              },
            },
            required: ["nodeId", "name"],
            additionalProperties: false,
          },
          description: "One entry per layer: its ID and the name to give it.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["updates", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "update_styles",
    description:
      'Change CSS on existing nodes without rewriting them; several updates in one call, each applying a style object to a list of nodes. Design tokens work as CSS variables.\n- On an artboard, top and left move it on the canvas.\n- Styles that would have no effect where the node sits are not applied; their keys come back in ignoredStyles.\n- shader: a shader fill painted behind a frame\'s content, given as JSON, e.g. {"shader":"mesh-gradient","params":{"colors":["var(--color-primary)","#fff"],"speed":1}}, with params named as the @paper-design/shaders-react components take them. "" removes it. Add "overVideo":true to paint it on top of the node\'s video fill, as an overlay. In write_html, put the same JSON in a data-shader attribute.\n- video: a video fill painted behind a frame\'s or rectangle\'s content and above its other fills, given as JSON, e.g. {"src":"https://example.com/clip.mp4","poster":"https://example.com/still.jpg","fit":"cover","loop":true,"muted":true,"autoplay":true,"speed":1,"start":0}. src is an https URL (uploaded clips have one too). Screenshots and exports show the poster frame. "" removes it. In write_html, put the same JSON in a data-video attribute.\n- transform: CSS ("rotateY(30deg) translateZ(40px)") or the 3D fields as JSON ({"rotateX":20,"rotateY":-30,"depth":40}). CSS replaces the layer\'s turns, depth and flips; JSON merges, null resetting a field. Fields: rotate (Z, degrees), rotateX, rotateY, depth (px, toward the camera), origin ([x, y] as 0 to 1 of the box), backface ("visible" or "hidden"), flipX, flipY. CSS the fields can\'t say (a skew, a translate) stays as raw CSS. transformOrigin and backfaceVisibility as CSS land in the same fields.\n- scene3d: a frame\'s camera as JSON, {"perspective":800,"perspectiveOrigin":[0.5,0.5],"mode":"preserve"}. perspective in px (absent: none); mode "preserve" keeps nested layers in one 3D space (Keep nested 3D), and then the frame\'s opacity, blend, filters, clipping, fills, strokes, shadows and shader or video fill are not drawn. "" removes it. perspective, perspectiveOrigin and transformStyle as CSS land in the same fields.',
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        updates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              nodeIds: {
                type: "array",
                items: {
                  type: "string",
                },
                description: "The nodes that get these styles.",
              },
              styles: {
                type: "object",
                propertyNames: {
                  type: "string",
                },
                additionalProperties: {
                  anyOf: [
                    {
                      type: "string",
                    },
                    {
                      type: "number",
                    },
                  ],
                },
                description:
                  'The styles, as a JSON object with camelCase keys in the shape of React.CSSProperties, e.g. {"backgroundColor": "#fff", "padding": "20px"}.',
              },
            },
            required: ["nodeIds", "styles"],
            additionalProperties: false,
          },
          description: "The style changes; each entry applies one style object to all of its nodes.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["updates", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "set_transform_3d",
    description:
      'Turn, tilt and stack layers in 3D, and give frames a camera, in one call (Figma\'s 3D transform and perspective). The same fields update_styles takes as transform and scene3d JSON.\n- transform: rotate (Z, the 2D turn), rotateX (tilt forward and back), rotateY (turn left and right), all in degrees; depth in px (translateZ, toward the camera); origin [x, y] as 0 to 1 of the box (default [0.5, 0.5]); backface "visible" or "hidden"; flipX and flipY. Fields merge; null resets one.\n- relative: true adds rotate, rotateX, rotateY and depth to what each layer has (nudge), instead of setting them.\n- scene3d (frames only): perspective in px (null: none), perspectiveOrigin [x, y], mode "flat" or "preserve". A tilt only looks 3D under a frame with a perspective; mode "preserve" keeps the frame\'s nested layers in one 3D space (a cube from six faces), and then the frame draws no opacity, blend, filters, clipping, fills, strokes, shadows or shader and video fills.\n- A card flip: two faces stacked in a preserve frame, the back one rotateY 180, both backface "hidden"; turning the frame rotateY 180 shows the back.\n- Answers with each node\'s fields after the change. get_node_info reports them too.',
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodeIds: {
          type: "array",
          items: { type: "string" },
          description: "The layers to change.",
        },
        transform: {
          type: "object",
          properties: {
            rotate: { type: ["number", "null"] },
            rotateX: { type: ["number", "null"] },
            rotateY: { type: ["number", "null"] },
            depth: { type: ["number", "null"] },
            origin: {
              anyOf: [{ type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 }, { type: "null" }],
            },
            backface: { anyOf: [{ type: "string", enum: ["visible", "hidden"] }, { type: "null" }] },
            flipX: { type: ["boolean", "null"] },
            flipY: { type: ["boolean", "null"] },
          },
          additionalProperties: false,
          description: "Transform fields to set; null resets one.",
        },
        scene3d: {
          type: "object",
          properties: {
            perspective: { type: ["number", "null"] },
            perspectiveOrigin: {
              anyOf: [{ type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 }, { type: "null" }],
            },
            mode: { anyOf: [{ type: "string", enum: ["flat", "preserve"] }, { type: "null" }] },
          },
          additionalProperties: false,
          description: "Frames only: the camera for the layers inside; null resets a field.",
        },
        relative: {
          type: "boolean",
          description: "Add the rotations and depth to what each layer has, instead of setting them.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodeIds", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "duplicate_nodes",
    description:
      "Copy nodes, each with everything inside it. Copied artboards are moved to an empty spot so they do not overlap the original. The answer gives each source ID and its copy's ID, plus descendantIdMap, which maps every node inside the source to its counterpart in the copy. Since you know the source's structure, that map lets you go straight to any copied node (to change its text with set_text_content, say) without looking it up first.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: {
                type: "string",
                description: "The node to copy.",
              },
              parentId: {
                description: "Optional. Where to put the copy. Defaults to the source node's own parent.",
                type: "string",
              },
            },
            required: ["id"],
            additionalProperties: false,
          },
          description:
            "The nodes to copy, each with an optional new parent; without one a copy lands next to its source, in the same parent.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["nodes", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "move_nodes",
    description:
      "Reorder or reparent existing layers while keeping their IDs, so IDs you already hold stay valid. Use this rather than duplicating and deleting, or rewriting the HTML, when all you want is a different place in the tree.\n\nEach move takes one of two forms:\n1. Next to a sibling: { nodeId, before: siblingId } or { nodeId, after: siblingId }. The parent is taken from the sibling. Handy when you know a neighbour.\n2. Into a parent: { nodeId, parentId, index? }. index is clamped to [0, childCount], 0 is first, and leaving it out appends. parentId 'root' means the root of the page the node is on now. Handy for moving into a particular container, or to its end.\n\nGood to know:\n- Moves run in order, each seeing the result of the ones before it.\n- In flex and flow parents a move changes the visual order. In freeform parents it changes stacking (the last child is drawn on top) and the node keeps its position on the canvas.\n- When the parent changes, Straye may adjust sizing (such as fill-container width or height) so the node does not collapse to nothing in its new parent.\n- Nodes can move to another page.\n- Not allowed: moving the root, moving into a node that cannot hold children, moving a node into itself or its own descendants, or using the node itself as the before/after sibling.\nAnswers with the resulting parentId and index of each move, plus affectedParents: the new child list of every parent whose order changed (sources and destinations, each once), so you can update your picture of the tree without calling get_children.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        moves: {
          minItems: 1,
          type: "array",
          items: {
            anyOf: [
              {
                type: "object",
                properties: {
                  nodeId: {
                    type: "string",
                    description: "The layer to move.",
                  },
                  before: {
                    type: "string",
                    description: "Put the layer directly before this sibling, in the sibling's parent.",
                  },
                },
                required: ["nodeId", "before"],
                additionalProperties: false,
              },
              {
                type: "object",
                properties: {
                  nodeId: {
                    type: "string",
                    description: "The layer to move.",
                  },
                  after: {
                    type: "string",
                    description: "Put the layer directly after this sibling, in the sibling's parent.",
                  },
                },
                required: ["nodeId", "after"],
                additionalProperties: false,
              },
              {
                type: "object",
                properties: {
                  nodeId: {
                    type: "string",
                    description: "The layer to move.",
                  },
                  parentId: {
                    type: "string",
                    description:
                      "The parent to move into; it must be able to hold children (a frame, for example). The string `'root'` stands for the root of the page the node is on now (the rootNodeId get_basic_info reports for that page).",
                  },
                  index: {
                    description:
                      "Optional. The position among the new parent's children, clamped to [0, childCount]. 0 is first; leave out to append.",
                    type: "integer",
                    minimum: 0,
                    maximum: 9007199254740991,
                  },
                },
                required: ["nodeId", "parentId"],
                additionalProperties: false,
              },
            ],
          },
          description: "The moves, run in order; each one sees the tree as the earlier ones left it.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["moves", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "finish_working_on_nodes",
    description:
      "Call this when you have finished. It clears the working indicator shown on the artboards you edited.\n\nPass the artboard IDs you worked on to clear just those; this is preferred, since it leaves other agents' indicators alone. Call it with no nodeIds to clear every indicator at once.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        nodeIds: {
          description: "Optional. The nodes whose indicators to clear. Leave out to clear them all.",
          type: "array",
          items: {
            type: "string",
          },
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_tokens",
    description: "Read the file's design tokens: colours, spacing, type and the rest.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        types: {
          description: "Optional. Only tokens of these types. Leave out for every type.",
          type: "array",
          items: {
            type: "string",
            enum: [
              "breakpoint",
              "color",
              "container",
              "fontFamily",
              "fontSize",
              "fontWeight",
              "letterSpacing",
              "lineHeight",
              "opacity",
              "radius",
              "spacing",
            ],
          },
        },
        namePattern: {
          description:
            'Optional. A glob matched, ignoring case, against the whole CSS variable name, with "*" as the wildcard: "--color-primary", "--color-*", "*-500", "*brand*". Leave out to skip name filtering.',
          type: "string",
        },
        format: {
          description:
            'Optional. "json" (default): structured tokens. "css": a plain `:root { ... }` stylesheet. "tailwind": a Tailwind v4 `@theme { ... }` block with namespaced variables.',
          type: "string",
          enum: ["json", "css", "tailwind"],
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "create_tokens",
    description:
      'Add design tokens to the file. Every entry needs `type`, `name` and `value`; a value of `var(--other-token)` makes it an alias of another token.\n- Tokens can have a separate dark-theme value: give `darkValue`, and `value` becomes the light-theme value.\n- Order matters. Add colours semantic first, then palette, and within that neutrals, then primary, secondary and accent. Add every other type from the smallest value to the largest.\n- Use tokens the file already has before adding new ones.\nAnswers with one `{name, result: "created"}` or `{result: "error", message}` per entry.',
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        tokens: {
          minItems: 1,
          type: "array",
          items: {
            type: "object",
            properties: {
              type: {
                type: "string",
                enum: [
                  "breakpoint",
                  "color",
                  "container",
                  "fontFamily",
                  "fontSize",
                  "fontWeight",
                  "letterSpacing",
                  "lineHeight",
                  "opacity",
                  "radius",
                  "spacing",
                ],
                description: "What kind of token this is.",
              },
              name: {
                type: "string",
                pattern: "^--[a-zA-Z0-9_-]+$",
                description: 'The CSS custom property name, e.g. "--color-primary".',
              },
              value: {
                anyOf: [
                  {
                    type: "string",
                  },
                  {
                    type: "number",
                  },
                ],
                description:
                  'The token\'s value. Colours: any CSS colour string, e.g. "#ff0000" or "oklch(...)". Sizes (spacing, radius, fontSize, container, breakpoint): px strings such as "8px". fontWeight: a number such as 400. lineHeight and letterSpacing: a string ("1.5px") or a number. opacity: a number from 0 to 1 (0.5) or a percentage ("50%"). An alias: a variable reference such as "var(--color-red)".',
              },
              darkValue: {
                anyOf: [
                  {
                    type: "string",
                  },
                  {
                    type: "number",
                  },
                ],
                description:
                  "Optional. The value for the dark theme, in the same form as value, which then applies to the light theme only. Without it both themes use value.",
              },
              description: {
                description: "Optional. A note, up to 1024 characters, on what the token is for and when to use it.",
                type: "string",
                maxLength: 1024,
              },
            },
            required: ["type", "name", "value"],
            additionalProperties: false,
          },
          description: "The tokens to add, one per entry. Names may repeat, but avoid it.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["tokens", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  {
    name: "set_tokens",
    description:
      "Change, rename or delete existing tokens, addressed by their full CSS variable name. Every entry needs `name`; the rest is optional.\n- `newName` renames the token.\n- `value` changes its value; `var(--other-token)` makes it an alias.\n- `darkValue` sets the dark-theme value (get_tokens reports it as darkValue).\n- `delete: true` removes the token.\nAnswers with one result per entry, with any error for that entry reported in place.",
    inputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        tokens: {
          minItems: 1,
          type: "array",
          items: {
            type: "object",
            properties: {
              name: {
                type: "string",
                pattern: "^--[a-zA-Z0-9_-]+$",
                description: 'The token to change, by its full CSS custom property name (e.g. "--color-primary").',
              },
              newName: {
                description:
                  'Optional. A new full CSS custom property name for the token (e.g. "--color-primary-strong").',
                type: "string",
                pattern: "^--[a-zA-Z0-9_-]+$",
              },
              value: {
                description: "Optional. The new value.",
                anyOf: [
                  {
                    type: "string",
                  },
                  {
                    type: "number",
                  },
                ],
              },
              darkValue: {
                description:
                  "Optional. A new dark-theme value only. If the token's light and dark values differ, value changes only the light one; if they are the same, value changes both.",
                anyOf: [
                  {
                    type: "string",
                  },
                  {
                    type: "number",
                  },
                ],
              },
              description: {
                description:
                  "Optional. A note, up to 1024 characters, on what the token is for and when to use it. An empty string removes it.",
                type: "string",
                maxLength: 1024,
              },
              delete: {
                description: "Optional. true removes the token completely.",
                type: "boolean",
              },
            },
            required: ["name"],
            additionalProperties: false,
          },
          description: "The tokens to change, applied in order.",
        },
        fileId: {
          type: "string",
          description: "Which file to act on (its ID, as list_files or open_file give it).",
        },
      },
      required: ["tokens", "fileId"],
      additionalProperties: false,
    },
    annotations: {
      destructiveHint: true,
    },
  },
  ...COMPONENT_TOOL_DEFINITIONS,
  ...PROTOTYPE_TOOL_DEFINITIONS,
  ...BREAKPOINT_TOOL_DEFINITIONS,
  ...ICON_TOOL_DEFINITIONS,
  ...SEO_TOOL_DEFINITIONS,
  ...ANIMATION_TOOL_DEFINITIONS,
  ...EMBED_TOOL_DEFINITIONS,
];

/** A tool that only reads: the ones a viewer's agent may see and call. */
export const readOnly = (tool: ToolDefinition) => tool.annotations.readOnlyHint === true;

/** How long one tool call may run before it answers that it timed out. */
export const TOOL_TIMEOUT_MS = 60_000;
