# Rive and Spline with Straye

How an agent builds a Rive animation or a Spline 3D scene with each tool's own MCP server, then places it in a
Straye design and wires it to a prototype. Straye never holds Rive or Spline credentials: the agent talks to each
server itself, and Straye only receives the exported file or scene.

## Rive

1. Open the Rive desktop editor (Windows or macOS; not the browser version). While it is open, its MCP server runs
   at `http://127.0.0.1:9791/mcp` (in Claude Code: `claude mcp add --transport http rive http://127.0.0.1:9791/mcp`).
2. Build or edit the file there: artboards, state machines and their inputs, events.
3. Export the `.riv` from the editor.
4. Call Straye's `place_rive` with the file: `file` (base64, about 3.5 MB at most), `url` (an https URL), or `asset`
   (one already uploaded to the Straye file). Give `nodeId` to put it on an existing frame or rectangle, or leave it
   out for a new frame the size of the artboard. `stateMachine`, `inputs` and `posterTime` are optional.
5. The answer lists the artboards, state machines and inputs. Set starting values with `set_embed_inputs`.

## Spline

1. Connect Spline's hosted MCP server at `https://mcp.spline.design/mcp` (in Claude Code:
   `claude mcp add --transport http --scope user spline https://mcp.spline.design/mcp`). It signs in with OAuth as
   the person, and each call counts toward their Spline plan's MCP limits.
2. Create or edit the scene there, with the variables and events the design needs.
3. Publish its code export (in Spline: Export, then Code). Its URL looks like
   `https://prod.spline.design/<id>/scene.splinecode`. A viewer link (`my.spline.design/...`), an editor link or a
   community page is not the scene and Straye refuses it.
4. Call Straye's `place_spline` with `url` set to that export URL. Straye fetches it once and keeps a copy with the
   file (up to 25 MB, counted against storage), so the design never depends on Spline's servers to draw. Give
   `nodeId` for an existing frame or rectangle, or leave it out for a new 800 by 600 frame. `variables`, `zoom` and
   `posterTime` are optional.
5. The answer lists the scene's variables (with their values) and events. Set starting values with
   `set_embed_inputs` (numbers, booleans or text). After publishing the scene again in Spline, the Embed section's
   Refresh from Spline button fetches the new export.

## Prototypes

Both kinds wire into `set_interactions`:

- A `setEmbedInput` action sets a value on an embed in the same top-level frame. For Rive: a state machine input
  (`input`, `value`), or with no value it fires a trigger. For Spline: a variable (`input` is its name, `value` a
  number, boolean or text), or with no value it emits an event on an object (`input` is `"mouseDown:Cube"`).
- An `embedEvent` trigger on the layer holding the embed runs when the embed reports that event. For Rive: the
  event's name. For Spline: `"mouseDown"` for the event on any object, or `"mouseDown:Cube"` for one object.

## What draws where

- The canvas plays embeds live on the motion clock: they pause off screen, in hidden tabs and with Play motion off.
  At most four Spline scenes play at once; others show a poster with a click-to-play button.
- Screenshots, exports and thumbnails show each embed at its poster time (1000 ms by default; for Spline, after the
  scene loads). A Spline scene that can't load in time is left blank rather than failing the picture.
- Copied JSX uses `@rive-app/react-canvas` and `@splinetool/react-spline`; copied HTML uses a canvas with the pinned
  Rive runtime, and Spline's `<spline-viewer>`. `<spline-viewer>` has no variables API, so starting variables apply
  in copied JSX only.
- Straye serves both runtimes from its own origin. A Spline scene can still reach Spline's or Google's servers by
  itself: Google Fonts for its text, and Spline's AI voice, webhook and API features when the scene uses them.
  Straye does not block those requests, so a scene that uses webhooks or AI voice reaches Spline's hosts wherever it
  plays, in the editor and on the render page alike.
