import type { NodeData } from "@straye/doc";
import { RiveLayer } from "./rive-layer";
import { SplineLayer } from "./spline-layer";

/** A node's embed on the canvas, drawn by its kind's layer (rive-layer.tsx, spline-layer.tsx). */
export function EmbedLayer({ node }: { node: NodeData }) {
  if (node.embed?.kind === "spline") return <SplineLayer node={node} />;
  if (node.embed?.kind === "rive") return <RiveLayer node={node} />;
  return null;
}
