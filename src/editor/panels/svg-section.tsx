import { setSvgPathAttrs, svgPaths } from "@straye/doc";
import { MinusIcon } from "../icons";
import { ColorField } from "./color-picker";
import { EmptySection, IconAction, NumberField, Row, Section } from "./controls";
import { common, useSelection } from "./use-selection";

// The "Shape" sections for SVGs: the fill and stroke of the paths inside, written as SVG attributes so the
// markup stays a plain, portable SVG. Box fills, borders and shadows on the SVG node itself stay in Fill and the
// other sections.

const isPaint = (value: string | undefined) => !!value && value !== "none";

export function SvgPaintSection() {
  const { store, nodes, readOnly } = useSelection();
  if (!nodes.length || !nodes.every((node) => node.type === "svg" && node.svg && svgPaths(node.svg).length))
    return null;
  const first = (id: string) => svgPaths(store.node(id)?.svg ?? "")[0]?.attrs ?? {};
  const fill = common(nodes, (node) => first(node.id).fill ?? "#000000");
  const stroke = common(nodes, (node) => first(node.id).stroke ?? "none");
  const width = common(nodes, (node) => Number.parseFloat(first(node.id)["stroke-width"] ?? "1"));

  /** Writes attributes on every path of every selected SVG. */
  const setAll = (attrs: Record<string, string | null>) => {
    store.edit((doc) => {
      for (const node of nodes) {
        let markup = store.node(node.id)?.svg ?? "";
        svgPaths(markup).forEach((_, index) => {
          markup = setSvgPathAttrs(markup, index, attrs);
        });
        doc.setSvg(node.id, markup);
      }
    });
  };

  return (
    <>
      {isPaint(fill ?? undefined) ? (
        <Section
          title="SVG fill"
          action={
            <IconAction label="Remove SVG fill" onClick={() => setAll({ fill: "none" })} disabled={readOnly}>
              <MinusIcon size={13} />
            </IconAction>
          }
        >
          <ColorField value={fill ?? "#000000"} disabled={readOnly} onChange={(value) => setAll({ fill: value })} />
        </Section>
      ) : (
        <EmptySection label="SVG fill" onAdd={() => setAll({ fill: "#D9D9D9" })} disabled={readOnly} />
      )}
      {isPaint(stroke ?? undefined) ? (
        <Section
          title="Stroke"
          action={
            <IconAction
              label="Remove stroke"
              onClick={() => setAll({ stroke: null, "stroke-width": null })}
              disabled={readOnly}
            >
              <MinusIcon size={13} />
            </IconAction>
          }
        >
          <Row>
            <div className="min-w-0 flex-1">
              <ColorField
                value={stroke ?? "#000000"}
                disabled={readOnly}
                onChange={(value) => setAll({ stroke: value })}
              />
            </div>
            <NumberField
              className="w-[72px] shrink-0"
              title="Stroke width"
              label="W"
              value={width}
              min={0}
              step={0.5}
              placeholder="Mixed"
              disabled={readOnly}
              onChange={(value) => setAll({ "stroke-width": String(value) })}
            />
          </Row>
        </Section>
      ) : (
        <EmptySection
          label="Stroke"
          onAdd={() => setAll({ stroke: "#000000", "stroke-width": "1" })}
          disabled={readOnly}
        />
      )}
    </>
  );
}
