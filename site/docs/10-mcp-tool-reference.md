---
section: Agents
title: MCP tool reference
lede: Straye's MCP server has 54 tools. A viewer's key, or a workspace that's read only, gets the read tools only.
---

## Files and pages

- `list_files` (read): Find files to work in.
- `open_file` (read): Make a Straye file the one this session works in, by ID or link, and answer with the same overview get_basic_info gives.
- `create_file`: Make a new, empty Straye file (or a copy of an existing one) in the user's active team.
- `create_page`: Add a page to the file.
- `rename_pages`: Give pages new names in the page list, several at once if needed.
- `get_basic_info` (read): Start here.
- `get_selection` (read): See what the user has selected: for each selected node its ID, name, component type, size and the artboard it sits in.

## Reading the design

- `get_node_info` (read): Everything about one node: its size, whether it is visible or locked, its parent and child IDs, the text of a Text node, and both its canvas position (worldX, worldY) and its position inside its parent (x, y).
- `get_children` (read): List a node's immediate children (at most 100 per call), each with its ID, name, component type, its own child count, and its position on the canvas (worldX, worldY) and within the parent (x, y).
- `get_tree_summary` (read): A cheap, compact outline of a node's subtree: one indented line per node with its component type, name, ID and size.
- `get_jsx` (read): Turn a node and everything inside it into JSX.
- `get_computed_styles` (read): Read the final CSS of one or more nodes in one call, as a map from node ID to a CSSProperties-style object (null for an ID that does not exist).
- `find_nodes` (read): Search for nodes by their computed styles, their text, or both, typically to find every place a token, a raw value or a piece of copy is used before changing them all.
- `get_fill_image` (read): Get the picture behind a node's image fill as base64 JPEG, downscaled when large so it stays within API limits.
- `get_font_family_info` (read): Check whether font families can be used, and list every weight and style each one has.
- `get_guide` (read): Fetch one of the built-in guides.

## Writing the design

- `write_html`: Turn HTML into design layers, either inside a node or in place of it.
- `create_artboard`: Add an artboard, a top-level frame, to the canvas, and get back its node ID to fill with write_html in insert-children mode.
- `update_styles`: Change CSS on existing nodes without rewriting them; several updates in one call, each applying a style object to a list of nodes.
- `set_text_content`: Change what Text nodes say, several at once if needed.
- `rename_nodes`: Give layers new names in the layer tree, several at once if needed.
- `duplicate_nodes`: Copy nodes, each with everything inside it.
- `move_nodes`: Reorder or reparent existing layers while keeping their IDs, so IDs you already hold stay valid.
- `delete_nodes`: Remove nodes, and everything inside them, from the design.
- `boolean_nodes`: Combine vector layers with a boolean operation, or flatten layers into a single path.
- `finish_working_on_nodes` (read): Call this when you have finished.

## Tokens

- `get_tokens` (read): Read the file's design tokens: colours, spacing, type and the rest.
- `create_tokens`: Add design tokens to the file.
- `set_tokens`: Change, rename or delete existing tokens, addressed by their full CSS variable name.

## Components

- `list_components` (read): List the components this file can use: its own main components (with their instance count) and those of the team libraries it has added.
- `create_component`: Make a main component from existing layers, like Ctrl Alt K in the editor.
- `create_instance`: Place an instance of a component.
- `set_instance_overrides`: Change one instance without touching its main: its variant, its component properties, and overrides on any of its layers (text, visibility, name, styles, or which component a nested instance shows).
- `set_slots`: Make frames inside a main component slots, or plain frames again.
- `detach_instance`: Detach instances, like Ctrl Alt B in the editor: each becomes a plain frame holding copies of the layers it showed, overrides applied, and keeps its ID.

## Prototypes and breakpoints

- `get_interactions` (read): Read what layers do in present mode: their interactions (with the names of the frames and layers they go to), scroll behaviour, and for top-level frames their flow starting point and presentation settings.
- `set_interactions`: Make layers interactive for present mode and shared prototypes, like the Prototype tab in the editor.
- `list_flows` (read): List the prototype's flows: the top-level frames marked as starting points, in reading order, with the frames each one can reach by navigating or opening overlays.
- `list_breakpoints` (read): List a responsive design's frames: its base and every breakpoint, widest range first, with the width each is designed at, its range (from, minWidth and maxWidth: the screen widths it applies to), the media query its overrides get in code, and how many overrides it stores.
- `create_breakpoint`: Add a breakpoint to a page design: a top-level frame that draws the design's layers live at another width, next to the design's other frames.
- `set_breakpoint_overrides`: Change a breakpoint without touching its base design: styles (any CSS, grid tracks and placement included), text and visibility of any layer, and the breakpoint frame's own width, name and styles.

## Icons

- `search_icons` (read): Search the built-in icon library: Lucide, or the free Hugeicons set.
- `insert_icon`: Insert an icon from the built-in library as an SVG layer, by its name from search_icons.

## SEO and accessibility

- `get_page_seo` (read): Get a page's SEO: the settings stored on its top-level frame, what they resolve to (the title falls back to the frame's name, social fields to the search ones), the length limits, and the <head> they produce.
- `set_page_seo`: Set a page's SEO on its top-level frame: title, description, slug, canonical, robots, social title, description and image, favicon, theme colour, language, site name, X handle and JSON-LD.
- `set_semantics`: Set what layers are in HTML: their tag (h1 to h6, p, a, button, nav, header, main, section, footer, ul, li, img and more), link href, target and rel, image alt text, decorative, loading and size hints, aria-label, role, lang and datetime.
- `audit_page` (read): Audit a page (a top-level frame) for SEO and accessibility, the way its code will be written: one h1, heading levels in order, alt text on images that aren't decorative, links and buttons with text (not "click here"), links with an href, title and description length, a social image, the page language, text contrast against its background in light and dark (WCAG AA errors, AAA notes; text over images is skipped), and tap targets at 24 px or more on phone sized pages.

## Comments

- `list_comment_threads` (read): Get an overview of the discussion in the open file.
- `get_comment_thread` (read): Read one comment thread in full, whatever its status: every visible message and reply, reactions, attachments, status, and the page and node it is pinned to.
- `list_comment_thread_authors` (read): Everyone who has started a thread or written a visible message in the open file: user ID, display name, how much they have posted and when they were last active.
- `set_comment_thread_status`: Mark a comment thread "resolved" or "open".

## Screenshots and export

- `get_screenshot` (read): Render one node to an image and return it as base64 data, shrunk as needed (to about 2000px on the longest side) so it fits within API limits.
- `export` (read): Save nodes as image or video files.
- `export_combined_pdf` (read): Put several nodes into one PDF, a page each, ordered by where they sit on the canvas (top to bottom, then left to right).

> **Start with get_basic_info.** It tells the agent which file and page are open, the artboards on it, and the file's tokens and fonts.
