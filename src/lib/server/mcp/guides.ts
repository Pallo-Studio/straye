// The text an agent reads about how to use Straye's MCP server: SERVER_INSTRUCTIONS goes out with the initialize
// response, and GUIDES are the topics get_guide serves. They are written for this server as it is: remote (no local
// files), with no image generation, and with the tools defined in tool-definitions.ts and its siblings.

export const SERVER_INSTRUCTIONS = `Straye is a design canvas for building web and mobile interfaces. Its MCP server lets you read the user's design files, see what they have selected, and build or change designs by writing HTML that becomes editable layers.

Before anything else, read the full guide once per session with get_guide({ topic: "straye-guide" }). Read it again if a long conversation may have pushed it out of context.

Essentials:
- Begin with get_basic_info for the file's pages, artboards, fonts and tokens, and get_selection for what the user is pointing at. With no fileId you get the file the user has open; list_files finds others.
- Page-aware tools act on the page the user is viewing unless you pass pageId. You can work on another page that way, but you cannot change which page the user sees.
- Call get_font_family_info before you first set type in a session, and favour the families get_basic_info reports. Font sizes in px, line height in px, letter spacing in em.
- For a new design with no design system to follow, write the user a short brief (palette, type, spacing, direction) before you build.
- Build in small steps: about one visual group per write_html call. duplicate_nodes plus update_styles and set_text_content is often quicker than writing more HTML.
- Check your work with get_screenshot. If an artboard cuts off its content, give it height: "fit-content" with update_styles instead of guessing a taller fixed height.
- In repeated rows, give icons and trailing controls fixed-width slots (flexShrink: 0) so they line up; gap alone will not.
- Call finish_working_on_nodes when you are done.
- Do not show node IDs to the user.
- When turning a design into code, take exact values from get_jsx, get_computed_styles and get_fill_image, never from screenshots.`;

const STRAYE_GUIDE = `# Working in Straye

The user watches the canvas while you work: every change appears as soon as the call returns. Work so that they can follow along, and so that what they see is always close to finished quality.

## 1. Get oriented

- **get_basic_info** comes first. It lists the pages (isActive marks the one the user is on), every artboard with its size, the fonts in use and the design tokens. Artboard widths tell you the target: around 390px is a phone, 768px a tablet, 1440px a desktop.
- **get_selection** shows what the user has selected. If they say "this" or "here", that is usually what they mean. If nothing is selected and the request is ambiguous, ask them to select something or name the artboard.
- **get_tree_summary** gives a cheap outline of a subtree; **get_children** lists one level; **get_node_info** reads one node, including its text.
- **get_screenshot** shows what something looks like. Scale 1 is enough for layout and colour; use 2 only to read small type.
- **get_jsx** and **get_computed_styles** give exact structure and values.
- **find_nodes** locates every use of a colour, token, style value or piece of copy, across the whole file by default.

Every file-scoped tool answers with a header naming the file (id and name) and a contentHash of its tokens. If the file is not the one you meant, stop and pass the right fileId. If the hash differs from the last time you read tokens, someone has changed them; read them again with get_tokens before relying on names or values.

### Pages

Tools that take pageId (get_basic_info, create_artboard, export and others) default to the user's current page, so work done without pageId lands where the user can see it. Pass pageId to work somewhere else without disturbing them. find_nodes searches all pages unless you scope it. Tools that take a nodeId act on whatever page that node is on. create_page adds pages and rename_pages renames them.

## 2. Plan before you draw

When asked for a new design and no design system or detailed direction is given, post a short brief to the user in chat before calling any tool that changes the file (create_artboard, write_html and the rest). The brief is part of what you deliver. Keep it to a few lines:

- **Concept**: one sentence on the look and feel you are going for and why it suits the request.
- **Palette**: five or six colours as hex values, each with its job (background, surface, text, muted text, accent, and so on).
- **Type**: the families, weights and a size scale.
- **Spacing**: the base unit and the steps you will use.

If the file already has design tokens, the brief should use them, and so should the design: refer to them as CSS variables, e.g. color: var(--color-primary).

## 3. Build in small steps

- One visual group per write_html call: a nav bar, a hero heading, one card shell, one row of a list, a footer. More than about fifteen lines of HTML in a call is a sign to split it.
- A component with parts is several calls. A card with a header, four rows and a footer is at least six.
- For repeated content, build the first item well, then copy it with duplicate_nodes (its descendantIdMap tells you the IDs inside each copy) and change the copies with set_text_content and update_styles.
- To reuse layers that already exist in a new arrangement, put \`<x-straye-clone node-id="..." style="..." />\` in your write_html markup. It copies that node's subtree, with your styles on top, for far fewer tokens than rewriting it.
- To restructure, use move_nodes. It keeps IDs, so nothing you hold goes stale. Do not delete and rewrite just to change order or parent.
- For other screen widths of a page design, add breakpoints (create_breakpoint, then set_breakpoint_overrides) instead of copying the design.

### Starting a new design

1. Post the brief.
2. create_artboard. With no size given, use 1440 x 900 for desktop, 768 x 1024 for tablet, 390 x 844 for mobile. Mobile artboards start with a status bar: get_guide({ topic: "mobile-status-bar" }).
3. Add content one group at a time with write_html.
4. Review (section 5) every few steps and fix what you find.
5. Call finish_working_on_nodes.

### Changing an existing design

1. Read the area first (get_tree_summary, get_screenshot) and match the conventions already there: tokens, fonts, spacing.
2. Make focused changes with update_styles, set_text_content, move_nodes, or write_html in replace mode for a single piece.
3. Review, then call finish_working_on_nodes.

## 4. Craft

Designs in Straye are judged by people who care about detail. Aim for work that looks deliberate.

**Layout and space**
- Use a spacing scale (for example 4, 8, 12, 16, 24, 32, 48, 64, 96) and stick to it.
- Group with proximity: related things close together, separate groups further apart. Large headings and hero areas need room around them.
- Prefer content sitting directly on the page over wrapping every section in a card. Use containers when they mean something (a selectable item, a distinct object), not as decoration.
- Lay out with flex, padding and gap. Use grid for genuine grids. Keep absolute positioning for decorative elements, and never cover an entire artboard with one absolute layer: it blocks the cursor from what lies beneath.
- In repeated rows (lists, tables, menus, layer trees) things must line up in columns. Give icons, badges and trailing actions fixed-width slots (width plus flexShrink: 0), even in rows where the slot is empty. Gap alone will not align columns when the content varies. After three or more rows, take a screenshot and check the columns are straight.

**Type**
- Hierarchy carries the design. Make the steps between display, heading, body and caption clearly different in size and weight; a timid scale reads as flat.
- Large display type usually looks better with slightly tightened letter spacing; small caps and tiny labels usually want a little extra.
- Body text 16px or larger on marketing pages and in consumer apps. Go below 13px only in dense tools, or for uppercase labels.
- Units: font-size in px (required), letter-spacing in em (unless the existing design uses px), line-height in px (relative values are fine if they do not produce fractional pixel heights).
- Check every family, weight and style with get_font_family_info before your first use of it in a session. It covers Google Fonts, the team's uploaded fonts, web-safe fonts and generic CSS families. A weight that does not exist breaks the design. Prefer families the file already uses.

**Colour**
- Default to a light scheme unless the user asks otherwise.
- Pick a restrained palette: neutrals for most of the surface and one accent used with intent. Add further colours when they have a job (status, categories, data series), and keep them in the same family of tone and saturation as the main accent.
- Choose the palette for the product and its audience; a bank, a children's game and a developer tool should not look alike. When asked for several directions, make them genuinely different, not variations of one palette.
- Readability comes first. Body text needs a contrast ratio of at least 4.5:1 against its background, and large text at least 3:1. Muted text and reduced opacity are useful for hierarchy, but check small muted text especially carefully.
- Use gradients, shadows and glows sparingly, and only where they add something.

**Tone**
- Match the register to the job. Product and productivity screens should be clear and calm. Marketing pages, consumer apps and brands with personality can be bolder: stronger colour, more expressive type, illustration, playful copy. Choose a couple of those that suit the brand rather than all of them.
- When a request is open-ended and the file is empty, pick one thing you can make very well and make it impressive, instead of a large but ordinary set of screens.

**Content**
- Write realistic copy and use realistic data, not lorem ipsum.
- No emoji as icons: use search_icons and insert_icon, inline SVG, or images.
- If placeholder content needs to mention a design tool, use Straye.

## 5. Review as you go

After each section you consider finished, take a screenshot and look at it critically, as a senior designer would. Give yourself a one-line verdict on each point below, then fix what fails before moving on:

- **Space**: consistent steps, nothing cramped, no gaps that look accidental.
- **Type**: readable sizes, comfortable line height, a clear difference between levels.
- **Contrast**: text easy to read at a glance; elements do not dissolve into their background.
- **Alignment**: edges and columns line up, especially icons and actions in repeated rows.
- **Fit**: nothing cut off at the artboard edge. If content clips, set the artboard to height: "fit-content" with update_styles; do not guess a new fixed height.
- **Variety**: the page has rhythm, with changes of scale or density, rather than identical blocks repeated.

Fix problems in place. Do not delete a whole piece of work and start again unless nothing else will do; it is discouraging for the user to watch. Content overflowing its frame is never a reason to rebuild.

## 6. Design tokens

- If the file has tokens, use them, through CSS variables (var(--color-primary)), in write_html, update_styles and SVG fill and stroke.
- To fade a colour token, use color-mix: color-mix(var(--color-primary) 40%, transparent), or with an opacity token, color-mix(var(--color-primary) var(--opacity-muted), transparent). The percentage multiplies the colour's own opacity.
- When asked to set up tokens, follow the Tailwind v4 theme naming unless told otherwise, and cover every namespace with a small set even if some are not used yet:
  - --color-*: colours for text, backgrounds, borders
  - --breakpoint-*: responsive widths (for top-level frames)
  - --spacing-*: padding, gap, width and height steps
  - --container-*: container widths and heights
  - --opacity-*: opacity percentages, e.g. 40%
  - --font-*: font family names
  - --font-weight-*: weights
  - --text-*: font sizes
  - --tracking-*: letter spacing, preferably in em
  - --leading-*: line heights, preferably in px
  - --radius-*: corner radii
- create_tokens order: for colours, semantic tokens before palette tokens, neutrals first, then primary, secondary and accent; for every other type, smallest value first. Tokens can carry a separate dark-theme value (darkValue).

## 7. Text

- set_text_content changes words without rebuilding the layer. Plain textContent keeps existing formatting where it can; pass runs for mixed formatting or links.
- In write_html, a paragraph with inline tags (strong, em, a, span with a style) stays one text layer.
- Code blocks: one element, one colour, white-space: pre (or <pre>).

## 8. Images

Straye has no image generation. For placeholders use solid fills, gradients or SVG shapes. For real images use https URLs, or data: URLs (they are uploaded and kept with the file), in <img src> or background-image. Local file paths and localhost URLs cannot be reached, because the server is remote.

## 9. Comments

If the user asks you to work through feedback, list_comment_threads shows the open threads and get_comment_thread reads one in full. Once a thread's feedback is fully dealt with, resolve it with set_comment_thread_status.

## 10. Taking a design into code

1. Read exact values with get_jsx (Tailwind or inline styles, optionally responsive across breakpoints), get_computed_styles, get_tokens and get_fill_image.
2. Use screenshots only to compare your result with the design, never as the source of sizes or colours.
3. Translate into the conventions of the user's codebase rather than pasting the export as it is.

## 11. Wrapping up

- Call finish_working_on_nodes when you are done, ideally with the IDs of the artboards you worked on, so other agents' indicators are left alone.
- Talk about layers by name or description ("the pricing section"), never by node ID.

## Other guides

- get_guide({ topic: "mobile-status-bar" }): status bar markup for mobile artboards.
- get_guide({ topic: "figma-import" }): bringing a Figma design into Straye.
`;

const MOBILE_STATUS_BAR_GUIDE = `# Mobile status bar

A phone mockup looks unfinished without the system status bar along the top. Rather than drawing one from scratch each time, paste the markup below as the first child of the mobile artboard (390px wide). It shows a phone-style bar: the time on the left; signal, Wi-Fi and battery on the right.

\`\`\`html
<div layer-name="Status bar" style="display: flex; align-items: center; justify-content: space-between; padding: 16px 28px 12px 36px; flex-shrink: 0;">
  <div layer-name="Time" style="font-family: system-ui; font-size: 17px; font-weight: 600; line-height: 22px; letter-spacing: -0.01em; color: #000000;">9:41</div>
  <svg layer-name="Indicators" width="78" height="13" viewBox="0 0 78 13" style="flex-shrink: 0; color: #000000;">
    <rect x="0" y="8.5" width="3" height="4" rx="1" fill="currentColor" />
    <rect x="4.5" y="6" width="3" height="6.5" rx="1" fill="currentColor" />
    <rect x="9" y="3.5" width="3" height="9" rx="1" fill="currentColor" />
    <rect x="13.5" y="0.5" width="3" height="12" rx="1" fill="currentColor" />
    <path d="M31 12.5 L29.23 10.73 A2.5 2.5 0 0 1 32.77 10.73 Z" fill="currentColor" />
    <path d="M26.05 7.55 A7 7 0 0 1 35.95 7.55 L34.18 9.32 A4.5 4.5 0 0 0 27.82 9.32 Z" fill="currentColor" />
    <path d="M23.22 4.72 A11 11 0 0 1 38.78 4.72 L37.01 6.49 A8.5 8.5 0 0 0 24.99 6.49 Z" fill="currentColor" />
    <rect x="49.5" y="1" width="24" height="11.5" rx="3.5" fill="none" stroke="currentColor" stroke-opacity="0.4" />
    <rect x="51.5" y="3" width="17" height="7.5" rx="2" fill="currentColor" />
    <path d="M75 4.75 A1.75 1.75 0 0 1 75 8.25 Z" fill="currentColor" fill-opacity="0.4" />
  </svg>
</div>
\`\`\`

## Colour

The bar is black, for light backgrounds. Over a dark or strongly coloured background, change color to #FFFFFF on both the Time text and the Indicators SVG (update_styles works on both after the bar is placed). The icons draw in currentColor, so that one property recolours all of them. Leave the rest of the markup as it is so every mobile artboard gets the same bar.

## When to leave it out

Only for screens that hide the system chrome on purpose: full-screen video, a camera viewfinder, an edge-to-edge splash screen. Every other mobile design should have it.
`;

const FIGMA_IMPORT_GUIDE = `# Bringing a Figma design into Straye

This applies when you have a Figma MCP server alongside Straye's and the user wants a Figma frame rebuilt on the Straye canvas.

## Resolve everything first

Straye builds layers from the HTML you pass to write_html, and it can only use values it understands. Figma output often contains references that mean nothing here: Figma variable names, var(--...) references to variables that do not exist in this Straye file, Tailwind classes, token names such as "primary-500" or "spacing.lg", and local asset URLs. Anything left unresolved is dropped or drawn wrong, without an error.

So before writing, turn every value into its concrete form, making as many extra Figma calls as it takes:

- **Colour**: literal values such as #3B82F6, rgb(...) or oklch(...).
- **Size**: fixed dimensions as px (16px, 390px). Auto-layout behaviour becomes the matching CSS: hug contents is width: fit-content, fill container is flex-grow: 1 or align-self: stretch, and so on. Read sizes from Figma rather than estimating them.
- **Spacing**: padding and gap in px.
- **Type**: the real family, weight, size, line height and letter spacing. Confirm each family and weight with get_font_family_info.
- **Images and icons**: public https URLs can be used as they are. URLs pointing at the Figma MCP's local server (http://localhost:...) cannot be reached by Straye, which runs remotely, so download them yourself: put SVGs in the HTML as inline <svg> markup, and raster images as data: URLs. Use the real asset; do not swap an SVG for a hand-drawn approximation or a CSS imitation.
- **Repeating backgrounds** (a Figma fill with background-repeat: repeat, such as a grid or texture): use a <div> with background-image: url(...), background-repeat: repeat and background-size. An <img> draws its image once and will not tile.

If the user wants Figma's variables kept as tokens, create them in Straye first with create_tokens, using the resolved values, and then refer to them as var(--name) in your HTML. Otherwise write literal values.

## Check before each write_html call

1. No var(--...) that is not a token in this Straye file (check with get_tokens).
2. No Tailwind or other classes: everything is in style="...".
3. Every element has its size or layout behaviour: px for fixed sizes, flex properties for flexible ones. If Figma left a dimension out, ask it again.
4. No token names standing in for values.
5. Every image is an https URL or a data: URL; no localhost URLs.

The usual write_html practice applies as well: build one visual group per call, then review with get_screenshot against the Figma original.

## Figma node IDs

The IDs of layers inside Figma instances are paths separated by semicolons, such as "I700:1100;2000:1000". To ask Figma about one such layer, use only the part after the last semicolon ("2000:1000").
`;

/**
 * The recipe for building Rive and Spline content with their own MCP servers and placing it here: the same text as
 * docs/agents/rive-spline.md (a test keeps them equal). Served by get_guide and as the "rive-spline" prompt.
 */
export const RIVE_SPLINE_GUIDE = `# Rive and Spline with Straye

How an agent builds a Rive animation or a Spline 3D scene with each tool's own MCP server, then places it in a
Straye design and wires it to a prototype. Straye never holds Rive or Spline credentials: the agent talks to each
server itself, and Straye only receives the exported file or scene.

## Rive

1. Open the Rive desktop editor (Windows or macOS; not the browser version). While it is open, its MCP server runs
   at \`http://127.0.0.1:9791/mcp\` (in Claude Code: \`claude mcp add --transport http rive http://127.0.0.1:9791/mcp\`).
2. Build or edit the file there: artboards, state machines and their inputs, events.
3. Export the \`.riv\` from the editor.
4. Call Straye's \`place_rive\` with the file: \`file\` (base64, about 3.5 MB at most), \`url\` (an https URL), or \`asset\`
   (one already uploaded to the Straye file). Give \`nodeId\` to put it on an existing frame or rectangle, or leave it
   out for a new frame the size of the artboard. \`stateMachine\`, \`inputs\` and \`posterTime\` are optional.
5. The answer lists the artboards, state machines and inputs. Set starting values with \`set_embed_inputs\`.

## Spline

1. Connect Spline's hosted MCP server at \`https://mcp.spline.design/mcp\` (in Claude Code:
   \`claude mcp add --transport http --scope user spline https://mcp.spline.design/mcp\`). It signs in with OAuth as
   the person, and each call counts toward their Spline plan's MCP limits.
2. Create or edit the scene there, with the variables and events the design needs.
3. Publish its code export (in Spline: Export, then Code). Its URL looks like
   \`https://prod.spline.design/<id>/scene.splinecode\`. A viewer link (\`my.spline.design/...\`), an editor link or a
   community page is not the scene and Straye refuses it.
4. Call Straye's \`place_spline\` with \`url\` set to that export URL. Straye fetches it once and keeps a copy with the
   file (up to 25 MB, counted against storage), so the design never depends on Spline's servers to draw. Give
   \`nodeId\` for an existing frame or rectangle, or leave it out for a new 800 by 600 frame. \`variables\`, \`zoom\` and
   \`posterTime\` are optional.
5. The answer lists the scene's variables (with their values) and events. Set starting values with
   \`set_embed_inputs\` (numbers, booleans or text). After publishing the scene again in Spline, the Embed section's
   Refresh from Spline button fetches the new export.

## Prototypes

Both kinds wire into \`set_interactions\`:

- A \`setEmbedInput\` action sets a value on an embed in the same top-level frame. For Rive: a state machine input
  (\`input\`, \`value\`), or with no value it fires a trigger. For Spline: a variable (\`input\` is its name, \`value\` a
  number, boolean or text), or with no value it emits an event on an object (\`input\` is \`"mouseDown:Cube"\`).
- An \`embedEvent\` trigger on the layer holding the embed runs when the embed reports that event. For Rive: the
  event's name. For Spline: \`"mouseDown"\` for the event on any object, or \`"mouseDown:Cube"\` for one object.

## What draws where

- The canvas plays embeds live on the motion clock: they pause off screen, in hidden tabs and with Play motion off.
  At most four Spline scenes play at once; others show a poster with a click-to-play button.
- Screenshots, exports and thumbnails show each embed at its poster time (1000 ms by default; for Spline, after the
  scene loads). A Spline scene that can't load in time is left blank rather than failing the picture.
- Copied JSX uses \`@rive-app/react-canvas\` and \`@splinetool/react-spline\`; copied HTML uses a canvas with the pinned
  Rive runtime, and Spline's \`<spline-viewer>\`. \`<spline-viewer>\` has no variables API, so starting variables apply
  in copied JSX only.
- Straye serves both runtimes from its own origin. A Spline scene can still reach Spline's or Google's servers by
  itself: Google Fonts for its text, and Spline's AI voice, webhook and API features when the scene uses them.
  Straye does not block those requests, so a scene that uses webhooks or AI voice reaches Spline's hosts wherever it
  plays, in the editor and on the render page alike.
`;

export const GUIDES: Record<string, { summary: string; text: string }> = {
  "straye-guide": {
    summary: "How to use the Straye tools well, from first look to review and hand-off",
    text: STRAYE_GUIDE,
  },
  "mobile-status-bar": {
    summary: "Ready-made status bar markup for mobile artboards",
    text: MOBILE_STATUS_BAR_GUIDE,
  },
  "figma-import": {
    summary: "How to carry a Figma design over into Straye",
    text: FIGMA_IMPORT_GUIDE,
  },
  "rive-spline": {
    summary: "How to build Rive and Spline content with their own MCP servers and place it here",
    text: RIVE_SPLINE_GUIDE,
  },
};

/** Straye has no image generation; asking get_guide for that topic gets this answer. */
export const IMAGE_GENERATION_OFF =
  "Straye cannot generate images. For a placeholder use a solid fill, a gradient or SVG shapes; for a real image pass an https URL or a data: URL.";
