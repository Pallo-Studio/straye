import { InspectOverlay } from "../inspect/overlay";
import { PrototypeOverlay } from "../prototype/noodles";
import { MeshHandles } from "../shaders/mesh-handles";
import { GradientHandles } from "../tools/gradient-handles";
import { GridOverlay } from "../tools/grid-overlay";
import { GuidesOverlay } from "../tools/guides-overlay";
import { MeasureOverlay } from "../tools/measure-overlay";
import { PathOverlay } from "../tools/path-overlay";
import { SpacingHandles } from "../tools/spacing-handles";

// The editing tools' own overlays (layout guides, grid tracks, gap and padding handles, pen and path editing, gradient handles,
// Alt measuring), kept out of overlay.tsx so the selection overlay stays small.

export function ToolOverlays() {
  return (
    <>
      <GuidesOverlay />
      <GridOverlay />
      <SpacingHandles />
      <PathOverlay />
      <GradientHandles />
      <MeshHandles />
      <MeasureOverlay />
      <PrototypeOverlay />
      <InspectOverlay />
    </>
  );
}
