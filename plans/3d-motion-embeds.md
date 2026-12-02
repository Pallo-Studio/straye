# 3D transforms, live animation, Rive and Spline

Status: planned, decisions locked (2026-12-02). Four PR stacks, shipped in this order: 3D, CSS animation, Rive,
Spline. Each stack lands on its own before the next starts.

Asked for by Dylan: Figma's 3D transform and perspective feature
(help.figma.com/hc/en-us/articles/44568893374999), CSS animations that play on the canvas, and Rive and Spline
integrations that agents can drive over MCP.

## Where the code stands

- Nodes are real DOM with a free-form camelCase CSS map (`packages/doc/src/types.ts:15`). No style prop is typed.
- Rotation is the string `transform: rotate(Ndeg)`. It is written by the rotate gesture (`interactions.ts:1001`) and
  the inspector (`layout-sections.tsx:145`), and read back with a regex (`geometry.ts:10`, `use-selection.ts:139`).
- **Existing bug:** both writers replace the whole `transform`. That deletes the `scaleY(-1)` flip written by Figma
  paste (`figma/convert.ts:1003`), and any 3D function an agent wrote through `update_styles`.
- Selection outlines use `quadOf` (`geometry.ts:22`), which combines the axis-aligned bounds, `offsetWidth/Height` and
  the sum of the ancestors' `rotate()` values. Hit testing uses `elementsFromPoint`, which already stays correct
  under 3D.
- SVG and PDF export reduce `matrix3d` to 2D (`exporters/extract.ts:301`). PNG on the server goes through real
  Chromium.
- Smart animate tweens position, size, opacity, background, colour, radius and shadow (`animate.ts:11`). It does not
  tween rotation.
- There is no `@keyframes` storage, no embed node type, and no Rive, Spline or Motion dependency. The HTML parser
  drops `iframe` and `object` (`html.ts:305`).
- The pattern to copy is shader and video fills. Each has a typed node field with instance overrides, a layer
  component, a shared scheduler (one rAF loop, IntersectionObserver, `ShaderClock`), `hasMedia` keeping artboards
  live, freezing for export and thumbnails, and on the server, CDP injection because `RENDER_CSP` is
  `script-src 'none'`.
- Figma clipboard (`fig.kiwi`) carries `Transform3d` (perspective, translateZ, rotateX, rotateY, rotateZ, or a list of
  transform functions, plus `backfaceHidden`), `Scene3d` (perspective, perspectiveOrigin, preserve3d) and Motion
  keyframe tracks. So 3D paste maps one to one.

## Decisions

| Area | Decision |
|---|---|
| Transform storage | Structured `node.transform` field, compiled to CSS. Migrate old `rotate()` strings. |
| 3D scope | Full Figma parity: rotate X, Y and Z, depth, origin, backface; frame perspective, keep nested 3D, flatten. |
| 3D editing | Inspector section plus an on-canvas orbit gizmo. Origin can be dragged. |
| SVG and PDF with 3D | Rasterize the 3D subtree as a high-DPI image inside the vector file. |
| 3D conflicts | Mirror Figma: with keep nested 3D on, opacity, blend, effects, clip and shader fills are disabled and fills and strokes are hidden, with a tooltip. |
| Animation model | Structured keyframes and animation props now, which plays CSS. A timeline UI later, writing to the same model. |
| Animation authoring | Animation section with presets, an Edit CSS drawer for raw keyframes, plus paste and `write_html`. |
| Playback | One shared clock for shaders, video, CSS, Rive and Spline. On by default, pauses offscreen and in hidden tabs. |
| Animated stills | A poster time per layer (default: end state). Stills seek to it. Video export steps animations. |
| Animation code | An export setting picks between CSS `@keyframes` (default) and Motion for JSX. |
| Rive and Spline | Native runtime nodes, lazy-loaded. |
| Assets | `.riv` uploaded to storage. A Spline `.splinecode` URL is cached to storage on insert. |
| Interactivity | v1: state machine inputs, Spline events and variables wired to prototype actions and triggers. |
| Embed code | `@rive-app/react-canvas` and `@splinetool/react-spline` for JSX. Canvas plus runtime, or `<spline-viewer>`, for HTML. |
| MCP | Straye tools for every new feature, plus an agent recipe for driving the Rive and Spline MCPs side by side. No proxying. |
| Figma paste | Map `Transform3d`, `Scene3d` and, where simple, Motion keyframe tracks. |
| Gating | All plans. Embed uploads count against storage quotas. |

## Stack 1: 3D transforms

### 1a. Transform model and migration (no visible change)
- `packages/doc/src/types.ts`: add `transform?: Transform` on `Node` and `Override`.

  ```ts
  type Transform = {
    rotate?: number            // Z, degrees, the existing 2D rotation
    rotateX?: number
    rotateY?: number
    depth?: number             // translateZ, px
    origin?: [number, number]  // 0..1 of the box, default [0.5, 0.5]
    backface?: 'visible' | 'hidden'
    flipX?: boolean
    flipY?: boolean
  }
  type Scene3d = {             // on frames
    perspective?: number       // px, absent = none
    perspectiveOrigin?: [number, number]
    mode?: 'flat' | 'preserve' // preserve = keep nested layers 3D
  }
  ```
- New `packages/doc/src/transform.ts`:
  - `compileTransform` produces the CSS `transform`, `transformOrigin` and `backfaceVisibility`, in one fixed order
    (perspective is never inlined): `translateZ rotateX rotateY rotateZ scale(flip)`.
  - `parseTransform` handles legacy strings and `write_html` input. It parses `rotate`, `rotateX/Y/Z`, `rotate3d`
    when axis-aligned, `translateZ`, `scaleX/Y(-1)`, and `perspective()`. Anything it cannot represent stays in
    `styles.transform` as raw CSS and is shown read-only.
- `render.ts:renderStyle`: merge the compiled transform with any raw remainder. Frames add `perspective`,
  `perspectiveOrigin` and `transformStyle`.
- Doc migration on load: move `styles.transform` into `node.transform` when it parses fully. This goes through the
  existing doc op path so the sync and MCP backends agree.
- Fix the two writers to set `transform.rotate` instead of replacing the string. Add tests that a flipped and rotated
  Figma paste survives a rotate gesture.
- Replace the regex readers (`geometry.ts:10`, `use-selection.ts:139`) with field reads.

### 1b. Geometry under 3D
- `geometry.ts`: replace the rotation-sum `quadOf` with `projectedQuad(id)`. It composes each ancestor's DOMMatrix
  (offset, transform about origin, parent perspective as a matrix) and projects the four corners. There is a fast
  path when no ancestor has 3D, so the 2D case and the 60 fps target on 5,000 layers are unchanged.
- `overlay.tsx`: draw selection and hover as SVG polygons from the projected quad. Resize handles sit on the projected
  corners, and resize drags still edit the untransformed width and height.
- Snapping, distances and flex drop keep using axis-aligned bounds of the projected quad. That is the honest answer
  for a tilted layer, and it is what Figma does.
- `layout-cache.ts` and `paints-outside.ts`: treat 3D as a transform. These already fall back to the DOM.
- `isolation: isolate` on shader and video nodes (`render.ts:42`) flattens preserve-3d. Drop it when the parent is
  preserve-3d, which is consistent with the conflict rules below.
- `contentVisibility: auto` on clipped artboards (`node-view.tsx:47`): verify it does not cull layers with a large
  depth value.

### 1c. Inspector and gizmo
- New `src/editor/panels/transform-section.tsx`:
  - Fields for rotate X, Y and Z and depth, all scrubbable, with mixed values across a multi-selection.
  - Reset control.
  - Origin picker: a 3x3 preset grid plus X and Y fields.
  - Backface toggle.
  - Flip buttons, which move off the old string.
- Frame-only `scene-section`: a perspective slider whose range scales with selection size (the Figma rule: the
  minimum keeps the camera out of the layers, the maximum is barely visible), perspective origin, and keep nested 3D
  or flatten.
- Conflict rules when keep nested 3D is on: opacity, blend, filters, clip content and shader fills are disabled on
  that frame, and fills and strokes are hidden, each with a tooltip. Applied by `renderStyle` as well as the UI, so
  agents cannot produce a canvas that differs from export.
- Gizmo in `tool-overlays.tsx`, shown when the selected layer has 3D or Alt is held on the rotate handle. Two rings
  (X and Y) drag-rotate, and Shift snaps to 15 degrees. A crosshair drags the origin.
- Hotkeys: none required. Reuse the existing hotkey panel to list the gizmo modifiers.

### 1d. Export, code, paste, animate, MCP
- `exporters/extract.ts`: when a subtree contains real 3D (a non-affine matrix or preserve-3d), render it to a
  high-DPI PNG with `modern-screenshot` and place it as `<image>` in SVG, or as an image XObject in PDF. Flat
  rotations stay vector.
- `tailwind.ts`: `rotate-x-*`, `rotate-y-*`, `translate-z-*`, `perspective-*`, `perspective-origin-*`,
  `transform-3d` and `transform-flat`, `backface-hidden`, `origin-*`, with arbitrary values for anything off scale.
  HTML and component code stay inline and need nothing new.
- `figma/convert.ts`: map `Transform3d` (fixed order, or a function list that `parseTransform` can represent, else a
  raw matrix3d) and `backfaceHidden`, and map `Scene3d` on frames.
- `prototype/player/animate.ts`: add the transform fields to `TWEENED`, interpolating each field rather than the
  matrix, so flips go the short way. `smart-plan.ts` matches as it does today.
- MCP:
  - `update_styles` accepts `transform` and `scene3d` keys, documented in the tool description.
  - New `set_transform_3d` (nodeIds, fields, relative or absolute) for agents that want one call.
  - `write_html` parses CSS 3D through `parseTransform`.
  - `get_node_info` and `get_computed_styles` report the structured fields.

## Stack 2: animation on the canvas

### 2a. Model
- `packages/doc/src/types.ts`:
  - Shell-doc `keyframes`: a map from name to `{ css: string }`, holding validated `@keyframes` bodies. It lives on
    the shell doc so names resolve across pages and libraries.
  - `node.animation?: Animation[]`, each with: name (a keyframes ref or a preset id), duration, delay, easing
    (token-able), iterations, direction, fillMode, trigger (`load`, `hover`, `inView`, `prototype`), and posterTime.
- Presets in `packages/doc/src/animation-presets.ts`: fade, slide in four directions, scale, spin, float, pulse,
  shake, flip3d and tilt3d (both on stack 1). Presets compile to keyframes, so export never depends on a runtime.
- Sanitizer: parse keyframe CSS with the same declaration allowlist logic as `svg-sanitize.ts`. It rejects `url()`
  to non-asset origins, `@import` and expression-like values. Keyframes are one of the few places where text goes
  straight into a `<style>` tag, so this sanitizer is the security boundary of the stack.

### 2b. Playback
- One `<style data-straye-keyframes>` per editor, built from the shell doc. `renderDocumentHtml` emits the same
  block for the server render.
- `node.animation` compiles to the `animation` longhands in `renderStyle`. Hover and in-view triggers compile to a
  class toggled by a tiny controller on the canvas. In code export, `:hover` and an IntersectionObserver snippet
  stand in for that controller.
- Generalize `ShaderClock` into `MotionClock` (`src/editor/motion/clock.ts`): one toggle in the zoom menu (renamed
  Play motion) for shaders, video, CSS animations and embeds. When paused or offscreen, all animations under an
  artboard get `animation-play-state: paused` and the WAAPI animations get `pause()`. It reuses the shader
  IntersectionObserver.
- `hasMedia` (`node-view.tsx:422`) also counts animated nodes, so animated artboards are never swapped for a still.

### 2c. Deterministic frames and video
- `freezeAnimations(root, t)`: for every `el.getAnimations({ subtree: true })`, `pause()` then set
  `currentTime = posterTime ?? end`. It is called in the same places as `freezeShaderLayers`: `export.ts`,
  `extract.ts` and `thumbnails.ts`.
- Server: `mcp/browser.ts` runs the same seek through CDP before the screenshot. Keyframes are CSS, so they need no
  script under `RENDER_CSP`.
- `mcp/video.ts`: per frame, set `document.timeline`-relative `currentTime` on every animation alongside the shader
  and video stepping. MP4 and WebM already exist through mediabunny. Add GIF as an output format.
- Reduced motion: the canvas honours `prefers-reduced-motion` by pausing, with a one-click override in the zoom
  menu.

### 2d. Authoring UI
- `src/editor/panels/animation-section.tsx`: a list of animations on the layer, each with preset or keyframes,
  timing, easing (the 7 existing prototype easings plus a custom cubic-bezier), trigger and poster time. Preview
  restarts on change.
- An Edit CSS drawer: a CodeMirror field holding the keyframes body, with live validation errors from the sanitizer.
  It creates and renames shared keyframes.
- Paste: pasting HTML that has a `<style>` with `@keyframes` imports the keyframes and maps `animation` styles.

### 2e. Code export
- An export setting, `animationOutput: 'css' | 'motion'`, defaulting to css.
  - **CSS:** HTML export gets a `<style>` with the keyframes used. JSX plus Tailwind gets `animate-[name_1s_ease]`
    and a sibling `animations.css`.
  - **Motion (JSX only):** emit `motion.div` with `animate` keyframes arrays and `transition`, translated from
    presets and from simple keyframes. Anything Motion cannot express falls back to CSS for that node, with a
    comment.
- `prototype-code.ts` and `component-code.ts` pick up the same output.

### 2f. Figma paste and MCP
- Figma Motion keyframe tracks: map manual tracks on the MOTION_* and TRANSFORM_3D_PERSPECTIVE properties to
  keyframes plus an animation, and skip animation presets we cannot read. Verify against real clipboard fixtures
  before writing the mapper. Add one to `figma/fixtures`.
- MCP:
  - `set_keyframes` (name, css): create, update or delete.
  - `set_animation` (nodeIds, animations, or a preset name).
  - `list_animation_presets`.
  - `write_html` honours `<style>@keyframes` and `animation`.
  - `get_screenshot` gains `time` (ms) to capture a chosen frame.
  - Video export documents animation stepping.

### 2g. Later: timeline
A Figma Motion-style timeline panel, with tracks per property and keyframes on a ruler, writing into the same
`keyframes` and `animation` model. Out of scope for this stack. It is listed so the model is not designed into a
corner: keyframes stay structured enough to edit as tracks.

## Stack 3: Rive

- **Model:**
  - `node.embed?: { kind: 'rive', asset, artboard?, stateMachine?, animation?, fit, alignment, inputs?: Record<string, number | boolean>, posterTime? }`
  - Instance overrides follow the `shader` pattern (`Override.embed | false`).
  - An embed is a fill-layer-like child that sits in a normal frame. Layout, clip and radius stay plain CSS.
- **Assets:**
  - Upload `.riv` through the existing asset path (`convex/assets.ts`, R2) with the quota check.
  - Drag and drop a `.riv` onto the canvas to create a frame sized to the artboard.
  - Strip and reject files over a size cap (proposed 20 MB).
- **Runtime:**
  - `@rive-app/canvas` is dynamic-imported on the first Rive node. Its wasm is served from our origin, pinned, and
    never loaded from a CDN.
  - `src/editor/embeds/rive-layer.tsx` mounts a `<canvas data-embed-layer>` and registers with `MotionClock`, so it
    pauses offscreen and when the clock is off.
  - One shared rive instance per file asset, decoded once and reused across nodes.
- **Inspector:**
  - An embed section with an artboard picker, state machine picker and fit and alignment.
  - A live inputs list read from the file (number, boolean and trigger), with editable defaults.
  - A poster time field.
- **Prototype:**
  - New action `setEmbedInput` (target embed node, input, value, or fire a trigger) in `prototype-model.ts`.
  - New trigger `embedEvent` (Rive events, by name).
  - In present mode, pointer events pass through to the runtime so hover and click state machines work.
- **Stills:**
  - `freezeEmbedLayers` seeks to the poster time, draws a frame and swaps in an `<img>`, as the shader freeze does.
  - On the server, inject the runtime through CDP from our own origin, as `drawPageShaders` does.
- **Code export:**
  - JSX: `@rive-app/react-canvas` `useRive` with the asset URL, state machine and initial inputs.
  - HTML: `<canvas>` plus a pinned runtime script.
- **Licensing:** exported `.riv` files from free Rive accounts carry Rive's splash. That is the user's file, so we do
  nothing about it.

## Stack 4: Spline

- Same `node.embed` with `kind: 'spline'`, `scene` (the cached asset), `sourceUrl`, `variables?`, `zoom?` and
  `posterTime?`.
- **Insert:**
  - Paste a `prod.spline.design/.../scene.splinecode` URL.
  - A Convex action fetches it once and stores it in R2. `sourceUrl` is kept, and a Refresh from Spline button
    re-fetches it.
  - Viewer share links (`my.spline.design/...`) are detected, and the user is told to copy the code export URL.
- **Runtime:**
  - `@splinetool/runtime` is dynamic-imported and mounted on a canvas, registered with `MotionClock`.
  - Spline scenes are heavy WebGL. Cap live Spline scenes at a small number per viewport (proposed 4). Beyond that,
    show the poster with a click-to-play overlay.
  - Each scene gets its own WebGL context, and browsers cap contexts at around 16, so the cap also protects the
    shader player's context.
- **Inspector:** a variables list (`getVariables` and `setVariable`), a list of events found in the scene, and zoom.
- **Prototype:** `setEmbedInput` maps to `setVariable` and `emitEvent`. `embedEvent` listens through
  `addEventListener` for mouseDown, mouseHover and the other scene events.
- **Stills and server:** the same freeze and CDP injection as Rive. Server render waits for the scene's load event,
  with a timeout that falls back to the cached poster.
- **Code export:** JSX uses `@splinetool/react-spline` (`<Spline scene=... onLoad=...>` that applies variables). HTML
  uses `<spline-viewer url=...>` with the pinned script.

## MCP and agents (across stacks)

- **Tools added:**
  - `set_transform_3d`, `set_keyframes`, `set_animation` and `list_animation_presets`.
  - `place_rive` (asset upload or URL, node, artboard, state machine) and `place_spline` (splinecode URL).
  - `set_embed_inputs`.
  - `get_screenshot` gains `time`.
- **Validation and docs:** each tool is added to `tool-definitions.ts`, gets a test in `src/lib/server/mcp`, and goes
  through the existing validation. The README and PLAN tool count go up from 54.
- **`write_html`:** learns `data-rive` and `data-spline` attributes, mirroring `data-shader` and `data-video`.
- **Agent recipe** (`docs/agents/rive-spline.md`, also exposed as an MCP prompt resource):
  - **Rive:** the official editor MCP runs at `http://127.0.0.1:9791/mcp` while the Rive editor is open. The agent
    builds or edits the `.riv`, exports it, then calls `place_rive` with the file.
  - **Spline:** the official hosted MCP is at `https://mcp.spline.design/mcp` (OAuth, calls count against the Spline
    plan). The agent creates or edits the scene, publishes the code export, then calls `place_spline` with the URL.
  - Straye never holds Rive or Spline credentials.

## Verification per stack

Each stack is proven before the next starts:
- **Unit:**
  - transform compile and parse round trips, including all legacy strings found in a prod doc scan
  - keyframe sanitizer fuzz cases
  - preset compile
  - Tailwind output
  - Figma fixtures for 3D and Motion
- **Canvas, at widths 390 and 1440:**
  - card flip, cube from six faces, tilted phone mock, and depth under perspective
  - selection outline traced on the projected quad
  - rotate gesture keeps the flip
  - conflict rules visible
- **Perf:** the existing Playwright perf suite. 60 fps drag on 5,000 layers must hold with 3D present but unused,
  and is measured again with 50 animated layers.
- **Export:**
  - PNG client and server show the same frame (poster time)
  - SVG and PDF embed the 3D raster
  - MP4 of an animated artboard steps cleanly with no dropped frames
- **Embeds:**
  - a Rive state machine driven by a prototype click
  - a Spline variable set by a prototype action
  - a live-scene cap with the click-to-play overlay
  - a thumbnail shows the poster
  - server screenshot through MCP
- **MCP:** each new tool called against a local deployment, checking the doc state in the data, not only the
  screenshot.

## Risks

- **Selection math under nested perspective** is the hardest part of stack 1. Prototype `projectedQuad` against
  `getBoxQuads` behaviour first, using Firefox's implementation as the reference, and fuzz it.
- **Keyframe CSS is injected text.** The sanitizer is the security boundary, so it needs a review before stack 2
  lands.
- **WebGL context pressure** from shaders, Rive and Spline together. Everything goes through one clock with a live
  cap.
- **Runtime weight:** Rive is about 1 MB of wasm and Spline is several MB. Both are dynamic imports only, and route
  preload must not pull them (`scripts/route-preload.ts`).
- **Figma Motion clipboard data** may be incomplete for presets. The mapper only handles manual tracks, and
  everything else pastes as the static frame.
