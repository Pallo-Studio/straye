import {
  canvasLines,
  renderStyle as docRenderStyle,
  hasBlocks,
  mediaStack,
  type NodeData,
  nodeRuns,
  sanitizeSvg,
  shaderOverlayStyle,
  svgRootAttrs,
  type TextRun,
} from "@straye/doc";
import { type CSSProperties, Fragment, memo, useCallback, useLayoutEffect, useRef } from "react";
import { ShaderClock, ShaderLayer } from "../shaders/layer";
import { useChildIds, useEditor, useNode, useViewField } from "../store";
import { VideoLayer } from "../video-fill/layer";
import { TextEditor } from "./text-editor";

// Nodes render as real DOM: a div per frame, rectangle and text, the SVG's own markup for SVG nodes, each with its
// style map as inline style. What you see on the canvas is exactly what the HTML and JSX exports produce. The
// rules live in @straye/doc (render.ts), shared with the server's render page that MCP screenshots are taken from.

function renderStyle(node: NodeData): CSSProperties {
  return docRenderStyle(node) as CSSProperties;
}

export const NodeView = memo(function NodeView({ id }: { id: string }) {
  const store = useEditor();
  const node = useNode(id);
  const childIds = useChildIds(id);
  const editing = useViewField("editingText", (editingText) => editingText === id);
  const ref = useRef<HTMLElement | null>(null);

  const register = useCallback(
    (element: HTMLElement | null) => {
      if (element) {
        ref.current = element;
        store.elements.set(id, element);
        return;
      }
      if (store.elements.get(id) === ref.current) store.elements.delete(id);
      ref.current = null;
    },
    [store, id],
  );

  if (!node) return null;
  const style = renderStyle(node);

  if (node.type === "svg" && node.boolean) {
    // A boolean group draws its result. Its children are laid out (so they can be picked, hovered and outlined
    // when selected) but never seen; they sit in their own space, which starts at the result box's offset.
    return (
      <div ref={register} data-node-id={id} className="straye-svg" style={style}>
        <ResultSvg markup={node.svg ?? ""} />
        <div
          data-boolean-operands=""
          style={{ position: "absolute", left: -node.boolean.x, top: -node.boolean.y, width: 0, height: 0, opacity: 0 }}
        >
          {childIds.map((child) => (
            <NodeView key={child} id={child} />
          ))}
        </div>
      </div>
    );
  }

  if (node.type === "svg") {
    return (
      <div
        ref={register}
        data-node-id={id}
        className="straye-svg"
        style={style}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized SVG markup from the document.
        dangerouslySetInnerHTML={{ __html: sanitizeSvg(node.svg ?? "") }}
      />
    );
  }

  if (node.type === "text") {
    if (editing) return <TextEditor id={id} node={node} style={style} register={register} />;
    return (
      <div ref={register} data-node-id={id} style={style}>
        {node.text ? <Runs runs={nodeRuns(node)} /> : "​"}
      </div>
    );
  }

  return (
    <div ref={register} data-node-id={id} style={style}>
      {(node.shader || node.video) && <FillLayers node={node} />}
      {childIds.map((child) => (
        <NodeView key={child} id={child} />
      ))}
    </div>
  );
});

/**
 * A text layer's words: a span per run with formatting of its own (@straye/doc rich-text.ts), bare text otherwise.
 * Links are spans that carry their link; nothing on the canvas navigates (present mode follows them).
 */
function Runs({ runs }: { runs: TextRun[] }) {
  // Text holding lists: a row per paragraph, its marker drawn as text (@straye/doc canvasLines).
  if (hasBlocks(runs))
    return (
      <>
        {canvasLines(runs).map(({ line, marker, style, markerStyle, contentStyle }, i) => (
          <div key={i} data-line="" style={style as CSSProperties}>
            {marker !== null && (
              <span data-marker="" style={markerStyle as CSSProperties}>
                {marker}
              </span>
            )}
            <div data-content="" style={contentStyle as CSSProperties}>
              {line.runs.length ? <Runs runs={line.runs} /> : "\u200b"}
              {/* A soft break ending the paragraph: its empty last line shows. */}
              {line.runs[line.runs.length - 1]?.text.endsWith("\n") && "\u200b"}
            </div>
          </div>
        ))}
      </>
    );
  return (
    <>
      {runs.map((run, i) =>
        run.styles || run.link ? (
          <span
            key={i}
            data-run=""
            data-link={run.link ? JSON.stringify(run.link) : undefined}
            style={run.styles as CSSProperties}
          >
            {run.text}
          </span>
        ) : (
          <Fragment key={i}>{run.text}</Fragment>
        ),
      )}
    </>
  );
}

/**
 * An SVG's markup as a direct child <svg> (the canvas styles `.straye-svg > svg`), next to React-managed siblings:
 * the root's attributes are copied on from the markup and its content set as HTML.
 */
function ResultSvg({ markup }: { markup: string }) {
  const ref = useRef<SVGSVGElement | null>(null);
  const clean = sanitizeSvg(markup);
  const open = /<svg\b[^>]*>/i.exec(clean);
  const inner = open ? clean.slice(open.index + open[0].length).replace(/<\/svg>\s*$/i, "") : "";
  const attrs = svgRootAttrs(clean);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    for (const name of element.getAttributeNames()) if (!(name in attrs)) element.removeAttribute(name);
    for (const [name, value] of Object.entries(attrs)) {
      if (name === "xmlns" || name.startsWith("on")) continue;
      if (element.getAttribute(name) !== value) element.setAttribute(name, value);
    }
  });
  // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized SVG markup from the document.
  return <svg ref={ref} dangerouslySetInnerHTML={{ __html: inner }} />;
}

/**
 * A node's shader and video layers in their places in the fill stack, bottom first, each with the overlay of the CSS
 * fills stacked over it (@straye/doc fills.ts). Later siblings paint over earlier ones at the same z-index.
 */
function FillLayers({ node }: { node: NodeData }) {
  return (
    <>
      {mediaStack(node).layers.map(({ kind, overlay }) =>
        kind === "shader" ? (
          <ShaderLayer key="shader" node={node} overlay={overlay} />
        ) : (
          <Fragment key="video">
            <VideoLayer node={node} />
            {overlay && <div data-video-overlay aria-hidden style={shaderOverlayStyle(overlay) as CSSProperties} />}
          </Fragment>
        ),
      )}
    </>
  );
}

/** Every top-level node of the current page, inside the transformed world layer. */
export const PageNodes = memo(function PageNodes({ pageId }: { pageId: string }) {
  const ids = useChildIds(null, pageId);
  return (
    <>
      <ShaderClock />
      {ids.map((id) => (
        <NodeView key={id} id={id} />
      ))}
    </>
  );
});
