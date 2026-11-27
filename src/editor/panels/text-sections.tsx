import { linesIn, linkRange, nodeRuns, pagePathOf, px, textLines } from "@straye/doc";
import { primaryFamily, WEIGHT_NAMES, weightsOf } from "../fonts";
import {
  AlignBottomIcon,
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignMiddleIcon,
  AlignRightIcon,
  AlignTopIcon,
  GapIcon,
  LineHeightIcon,
  TokensIcon,
} from "../icons";
import { useView } from "../store";
import { sharedLink } from "../text-format";
import { toggleList } from "../tools/commands";
import { NumberField, Row, Section, Seg, SelectField } from "./controls";
import { FontPicker } from "./font-picker";
import { TokenNumberField } from "./token-field";
import { common, useSelection } from "./use-selection";

export function TextSection() {
  // Each formatting the text shows (or the selected characters show) counts, so differing runs read as Mixed.
  const { nodes: layers, texts: nodes, readOnly, setText: set, range } = useSelection();
  if (!layers.length || !layers.every((node) => node.type === "text")) return null;
  const family = common(nodes, (node) => node.styles.fontFamily ?? "Inter");
  const weight = common(nodes, (node) => node.styles.fontWeight ?? "400");
  const italic = common(nodes, (node) => node.styles.fontStyle === "italic");
  const sizeRaw = common(nodes, (node) => node.styles.fontSize ?? "16px");
  const size = sizeRaw !== null ? (px(sizeRaw) ?? null) : null;
  const lineHeight = common(nodes, (node) => node.styles.lineHeight ?? "normal");
  const tracking = common(nodes, (node) => node.styles.letterSpacing ?? "normal");
  const align = common(nodes, (node) => node.styles.textAlign ?? "left");
  const vertical = common(nodes, (node) =>
    node.styles.display === "flex"
      ? node.styles.justifyContent === "center"
        ? "middle"
        : node.styles.justifyContent === "flex-end"
          ? "bottom"
          : "top"
      : "top",
  );
  const weights = weightsOf(primaryFamily(family ?? "") ?? "Inter");

  // Letter spacing shows in % of the font size (em x 100), so it scales with the type; px values show as px.
  const trackingPx = tracking !== null ? px(tracking) : null;
  const trackingEm = tracking?.endsWith("em") ? Number.parseFloat(tracking) : null;
  const trackingValue =
    tracking === null
      ? null
      : trackingPx !== null
        ? trackingPx
        : trackingEm !== null
          ? Math.round(trackingEm * 1000) / 10
          : 0;
  const lineHeightPx = lineHeight !== null ? px(lineHeight) : null;
  const lineValue =
    lineHeight === null ? null : (lineHeightPx ?? (lineHeight === "normal" ? null : Number.parseFloat(lineHeight)));

  return (
    <Section
      title="Text"
      action={
        <span className="flex items-center gap-2 text-text-2">
          {range && (
            <span className="flex h-5 items-center rounded-[6px] bg-accent-tint px-[7px] text-[11px] leading-[14px] text-accent-text">
              {range.end - range.start === 1 ? "1 character" : `${range.end - range.start} characters`}
            </span>
          )}
          <TokensIcon />
        </span>
      }
    >
      <FontPicker value={family} disabled={readOnly} onChange={(value) => set({ fontFamily: value })} />
      <Row>
        <SelectField
          label="Font style"
          className="flex-1"
          value={weight === null || italic === null ? null : `${weight}${italic ? " italic" : ""}`}
          disabled={readOnly}
          options={[false, true].flatMap((slanted) =>
            weights.map((w) => ({
              value: `${w}${slanted ? " italic" : ""}`,
              label: `${WEIGHT_NAMES[w] ?? String(w)}${slanted ? " Italic" : ""}`,
            })),
          )}
          onChange={(value) => {
            const [fontWeight, style] = value.split(" ");
            set({ fontWeight, fontStyle: style === "italic" ? "italic" : null });
          }}
        />
        <TokenNumberField
          className="w-[84px] shrink-0"
          title="Font size"
          raw={sizeRaw}
          value={size}
          types={["fontSize"]}
          min={1}
          disabled={readOnly}
          placeholder="Mixed"
          onChange={(value) => set({ fontSize: value })}
          onToken={(value) => set({ fontSize: value })}
        />
      </Row>
      <Row>
        <TokenNumberField
          className="min-w-0 flex-1"
          label={<LineHeightIcon />}
          title="Line height (0 for Auto)"
          raw={lineHeight}
          value={lineValue}
          types={["lineHeight"]}
          placeholder={lineHeight === "normal" ? "Auto" : "Mixed"}
          min={0}
          disabled={readOnly}
          onChange={(value) =>
            set({
              // 0 goes back to Auto, the font's own line height.
              lineHeight:
                value === 0
                  ? null
                  : lineHeightPx === null && lineHeight !== "normal" && value < 4
                    ? String(value)
                    : `${value}px`,
            })
          }
          onToken={(value) => set({ lineHeight: value })}
          toNumber={(css) => (css.endsWith("px") ? Number.parseFloat(css) : null)}
        />
        <TokenNumberField
          className="min-w-0 flex-1"
          label={<GapIcon />}
          title="Letter spacing"
          raw={tracking}
          value={trackingValue}
          types={["letterSpacing"]}
          suffix={trackingPx !== null ? "px" : "%"}
          step={trackingPx !== null ? 1 : 0.5}
          disabled={readOnly}
          placeholder="Mixed"
          onChange={(value) =>
            set({ letterSpacing: trackingPx !== null ? `${value}px` : value === 0 ? null : `${value / 100}em` })
          }
          onToken={(value) => set({ letterSpacing: value })}
          toNumber={(css) => (css.endsWith("em") ? Math.round(Number.parseFloat(css) * 1000) / 10 : null)}
        />
      </Row>
      <Row>
        <Seg
          label="Text align"
          className="flex-1"
          value={align === "start" ? "left" : align === "end" ? "right" : align}
          disabled={readOnly}
          options={[
            { value: "left", label: "Align left", icon: <AlignLeftIcon /> },
            { value: "center", label: "Align centre", icon: <AlignCenterIcon /> },
            { value: "right", label: "Align right", icon: <AlignRightIcon /> },
            { value: "justify", label: "Justify", icon: <AlignJustifyIcon /> },
          ]}
          onChange={(value) => set({ textAlign: value === "left" ? null : value })}
        />
        <Seg
          label="Vertical align"
          className="w-[92px] shrink-0"
          value={vertical}
          disabled={readOnly}
          options={[
            { value: "top", label: "Align top", icon: <AlignTopIcon /> },
            { value: "middle", label: "Align middle", icon: <AlignMiddleIcon /> },
            { value: "bottom", label: "Align bottom", icon: <AlignBottomIcon /> },
          ]}
          onChange={(value) =>
            set(
              value === "top"
                ? { display: null, flexDirection: null, justifyContent: null }
                : {
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: value === "middle" ? "center" : "flex-end",
                  },
            )
          }
        />
      </Row>
    </Section>
  );
}

/**
 * The inline link of the words being typed into (@straye/doc rich-text.ts): what the selection or the caret's link
 * points at, and a field that opens the link field over the text (Ctrl K).
 */
export function LinkSection() {
  const { store, readOnly } = useSelection();
  const editing = useView((view) => view.editingText);
  const textRange = useView((view) => view.textRange);
  if (!editing || !textRange || textRange.id !== editing) return null;
  const node = store.node(editing);
  if (node?.type !== "text") return null;
  const runs = nodeRuns(node);
  const around = textRange.end === textRange.start ? linkRange(runs, textRange.start) : null;
  const target = around ? { start: around.start, end: around.end } : textRange;
  const link = around?.link ?? sharedLink(node, textRange.start, textRange.end);
  const page = link?.nodeId ? store.node(link.nodeId) : undefined;
  const label = link ? (page ? `${page.name}  ${pagePathOf(page)}` : (link.href ?? "Missing page")) : null;
  const canLink = target.end > target.start && !readOnly;
  return (
    <Section title="Link" action={<span className="text-[11px] leading-[14px] text-text-fade">Ctrl K</span>}>
      <button
        type="button"
        disabled={!canLink}
        className="flex h-7 min-w-0 items-center gap-2 rounded-[8px] bg-tray px-2 text-left text-xs leading-4 dark:bg-[#222226]"
        onClick={() => store.set({ linkEdit: { id: editing, ...target } })}
      >
        <span className={label ? "min-w-0 flex-1 truncate text-text" : "min-w-0 flex-1 truncate text-text-3"}>
          {label ?? (canLink ? "Add a link to the selection" : "Select words to link")}
        </span>
        {link?.target === "_blank" && (
          <span className="shrink-0 text-[11px] leading-[14px] text-text-fade">New tab</span>
        )}
      </button>
      <p className="text-[11.5px] leading-4 text-text-2">
        A URL or a page. Code writes an a inside the text; in present mode it goes there.
      </p>
    </Section>
  );
}

export function FormattingSection() {
  const { store, nodes: layers, texts: nodes, readOnly, setText: set, range } = useSelection();
  const caret = useView((view) => (view.editingText ? view.textRange : null));
  if (!layers.length || !layers.every((node) => node.type === "text")) return null;
  const transform = common(nodes, (node) => node.styles.textTransform ?? "none");
  // The paragraphs' list format (@straye/doc rich-text.ts): of those the caret or selection touches while typing,
  // else of every paragraph.
  const listOf = (node: (typeof layers)[number]) => {
    const all = textLines(nodeRuns(node));
    const span = caret && caret.id === node.id ? caret : (range ?? null);
    const indices = span && span.id === node.id ? linesIn(all, span.start, span.end) : all.map((_, i) => i);
    const kinds = new Set(indices.map((i) => all[i]?.block?.list ?? "none"));
    return kinds.size === 1 ? ([...kinds][0] as string) : "mixed";
  };
  const list = common(layers, listOf);
  const wrap = common(nodes, (node) =>
    node.styles.wordBreak === "keep-all" ? "keep" : (node.styles.textWrap ?? "wrap"),
  );
  const lines = common(nodes, (node) => (node.styles.WebkitLineClamp ? Number(node.styles.WebkitLineClamp) : null));
  const labelled = (label: string, control: React.ReactNode) => (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-xs leading-4 text-text-2">{label}</span>
      <div className="min-w-0 flex-1">{control}</div>
    </div>
  );
  return (
    <Section title="Formatting">
      {labelled(
        "List",
        <Seg
          label="List"
          value={list === "mixed" ? null : list}
          disabled={readOnly}
          options={[
            { value: "none", label: "–" },
            { value: "bullet", label: "\u2022 List" },
            { value: "ordered", label: "1. List" },
          ]}
          onChange={(value) => toggleList(store, value === "none" ? null : (value as "bullet" | "ordered"))}
        />,
      )}
      {labelled(
        "Case",
        <Seg
          label="Case"
          value={transform}
          disabled={readOnly}
          options={[
            { value: "none", label: "–" },
            { value: "uppercase", label: "AA" },
            { value: "lowercase", label: "aa" },
            { value: "capitalize", label: "Aa" },
          ]}
          onChange={(value) => set({ textTransform: value === "none" ? null : value })}
        />,
      )}
      {labelled(
        "Wrap",
        <SelectField
          label="Wrap"
          className="w-full"
          value={wrap}
          disabled={readOnly}
          options={[
            { value: "wrap", label: "Default" },
            { value: "balance", label: "Balance" },
            { value: "pretty", label: "Pretty" },
            { value: "nowrap", label: "No wrap" },
            // CJK: lines break between words, not inside them (word-break: keep-all).
            { value: "keep", label: "Keep words" },
          ]}
          onChange={(value) =>
            set(
              value === "keep"
                ? { textWrap: null, wordBreak: "keep-all" }
                : { textWrap: value === "wrap" ? null : value, wordBreak: null },
            )
          }
        />,
      )}
      {labelled(
        "Max lines",
        <NumberField
          value={lines}
          placeholder="None"
          min={0}
          disabled={readOnly}
          onChange={(value) =>
            set(
              value > 0
                ? {
                    WebkitLineClamp: Math.round(value),
                    display: "-webkit-box",
                    WebkitBoxOrient: "vertical",
                    overflow: "hidden",
                  }
                : { WebkitLineClamp: null, display: null, WebkitBoxOrient: null, overflow: null },
            )
          }
        />,
      )}
    </Section>
  );
}
