import { type AuditFinding, type AuditRule, baseOf, type NodeData, pagePathOf, resolveSeo } from "@straye/doc";
import { cn } from "@straye/ui";
import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { zoomToSelection } from "../actions";
import { FrameIcon } from "../icons";
import { SelectField } from "../panels/controls";
import { SemanticsSection } from "../panels/semantics-section";
import { type EditorStore, useEditor, useView } from "../store";
import { HeadingPicker } from "./heading-picker";
import { LivePageAudit } from "./live-audit";
import { openPageSeo, type SeoTab, seoState, useSeo } from "./state";

// The left panel's SEO tab (13 SEO and semantics, "SEO tab, audit"): a page's head at a glance, and its checks,
// run live as the design changes. A finding selects its layer; one about the head opens Page SEO on its tab.

const SEVERITY_DOT: Record<AuditFinding["severity"], string> = {
  error: "bg-danger",
  warning: "bg-[#D9A400]",
  info: "bg-text-fade",
};

/** Page wide findings, and the Page SEO tab that fixes each. */
const HEAD_RULES: Partial<Record<AuditRule, SeoTab>> = {
  "title-missing": "search",
  "title-length": "search",
  "description-missing": "search",
  "description-length": "search",
  "lang-missing": "search",
  "social-image": "social",
  "json-ld-sample": "data",
};

/** The page the tab shows: the one picked, else the selection's, else the first on the canvas page. */
function usePage(store: EditorStore): { frames: NodeData[]; frame: NodeData | null } {
  const pageId = useView((view) => view.pageId);
  const selection = useView((view) => view.selection);
  useView((view) => view.docTick);
  const picked = useSeo((view) => view.frameId);
  const frames = store
    .childIds(null, pageId)
    .map((id) => store.node(id))
    // A design with breakpoints is one page: its breakpoints share the base's SEO and are audited with it.
    .filter((node): node is NodeData => node?.type === "frame" && !store.doc.rawNode(node.id)?.breakpoint);
  const top = selection[0] ? store.path(selection[0])[0] : undefined;
  const selected = top ? baseOf(store.doc, top) : undefined;
  const frame =
    frames.find((node) => node.id === picked) ?? frames.find((node) => node.id === selected) ?? frames[0] ?? null;
  return { frames, frame };
}

export function SeoPanel() {
  const store = useEditor();
  const { frames, frame } = usePage(store);
  const frameId = frame?.id ?? null;
  const audit = useMemo(() => new LivePageAudit(store, frameId), [store, frameId]);
  useEffect(() => audit.start(), [audit]);
  const { result, updating } = useSyncExternalStore(audit.subscribe, audit.getSnapshot, audit.getSnapshot);
  const [severity, setSeverity] = useState<"all" | AuditFinding["severity"]>("all");
  const [editing, setEditing] = useState<{ frameId: string; finding: AuditFinding } | null>(null);
  const selection = useView((view) => view.selection);
  const readOnly = useView((view) => view.readOnly);
  const activeEdit = editing?.frameId === frameId ? editing.finding : null;
  if (!frame)
    return (
      <div className="px-4 py-6 text-[12.5px] leading-[18px] text-text-2">
        Pages are top-level frames. Draw a frame on the canvas to give this page its SEO and checks.
      </div>
    );
  const seo = resolveSeo(frame);
  const stored = frame.seo ?? {};
  const extras = [
    stored.description ? "Description" : null,
    stored.socialImage ? "social image" : null,
    stored.jsonLd?.length ? `JSON-LD ${stored.jsonLd.map((block) => block.preset).join(", ")}` : null,
  ].filter(Boolean);
  const count = (severity: AuditFinding["severity"]) =>
    result?.findings.filter((finding) => finding.severity === severity).length ?? 0;
  const errors = count("error");
  const warnings = count("warning");
  const findings = result?.findings.filter((finding) => severity === "all" || finding.severity === severity) ?? [];

  const open = (finding: AuditFinding) => {
    const tab = HEAD_RULES[finding.rule];
    if (tab) return openPageSeo(store, frame.id, tab);
    setEditing(finding.rule === "contrast" || finding.rule === "tap-target" ? null : { frameId: frame.id, finding });
    store.select([finding.nodeId]);
    requestAnimationFrame(() => zoomToSelection(store));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col pt-2.5">
      <div className="flex flex-col gap-2 px-3 pb-3 shadow-[inset_0_-1px_0_var(--color-border)]">
        <SelectField
          label="Page"
          className="h-[30px]"
          value={frame.id}
          options={frames.map((node) => ({ value: node.id, label: node.name }))}
          onChange={(frameId) => seoState(store).set({ frameId })}
        />
        <div className="flex flex-col gap-0.5 px-0.5">
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs leading-4 text-text">
            <span className="shrink-0 text-text-2">
              <FrameIcon size={12} stroke={1.8} />
            </span>
            <span className="min-w-0 truncate">{stored.title ? seo.title : "No title yet"}</span>
            <span
              className="max-w-full truncate font-mono text-[11px] leading-[14px] text-text-fade"
              title={pagePathOf(frame)}
            >
              {pagePathOf(frame)}
            </span>
          </span>
          <span className="text-[11.5px] leading-4 text-text-2">
            {extras.length ? extras.join(", ") : "No description or social image"}
          </span>
        </div>
        <button
          type="button"
          onClick={() => openPageSeo(store, frame.id)}
          className="flex h-7 items-center justify-center rounded-[8px] bg-card text-xs leading-4 font-semibold text-text shadow-[0_0_0_1px_var(--color-line),0_1px_2px_rgb(14_18_27/0.06)] hover:bg-inset dark:bg-[#26262a]"
        >
          Edit page SEO
        </button>
      </div>
      <div className="flex flex-col gap-2 px-3 pt-3 pb-2">
        <div className="flex h-5 items-center justify-between">
          <h3 className="text-[12.5px] leading-4 font-semibold tracking-[-0.01em] text-text">Checks</h3>
          <span className="text-[11.5px] leading-4 text-text-2" role="status">
            {updating ? "Updating checks…" : "Light and dark"}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Pill className="bg-danger-bg text-danger-text" dot="bg-danger" hidden={!errors}>
            {errors} {errors === 1 ? "error" : "errors"}
          </Pill>
          <Pill className="bg-warn-bg text-warn-text" dot="bg-[#D9A400]" hidden={!warnings}>
            {warnings} {warnings === 1 ? "warning" : "warnings"}
          </Pill>
          {result && <Pill className="bg-tray font-normal text-text-2">{result.passed.length} passed</Pill>}
        </div>
        <SelectField
          label="Show"
          value={severity}
          options={[
            { value: "all", label: `All findings (${result?.findings.length ?? 0})` },
            { value: "error", label: `Errors (${errors})` },
            { value: "warning", label: `Warnings (${warnings})` },
            { value: "info", label: `Information (${count("info")})` },
          ]}
          onChange={setSeverity}
        />
      </div>
      {activeEdit &&
        (activeEdit.rule === "h1-missing" || (selection.length === 1 && selection[0] === activeEdit.nodeId)) && (
          <section className="max-h-[45%] shrink-0 overflow-y-auto border-y border-border" aria-label="Edit finding">
            <div className="flex items-start gap-2 px-3 pt-2">
              <span className="min-w-0 flex-1 break-words text-xs font-semibold text-text">{activeEdit.message}</span>
              <button
                type="button"
                className="shrink-0 text-xs text-accent-text hover:underline"
                onClick={() => setEditing(null)}
              >
                Close
              </button>
            </div>
            {readOnly && <p className="px-3 pt-2 text-xs text-text-2">View only. An editor can update these fields.</p>}
            {activeEdit.rule === "h1-missing" ? (
              <HeadingPicker frameId={frame.id} onDone={() => setEditing(null)} />
            ) : (
              <SemanticsSection key={activeEdit.nodeId} />
            )}
          </section>
        )}
      <ul className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-4" aria-label="Findings" aria-busy={updating}>
        {result && !updating && result.findings.length === 0 && (
          <li className="px-2 py-3 text-[12.5px] leading-[18px] text-text-2">
            Nothing to fix. Headings, images, links, contrast and the head all check out.
          </li>
        )}
        {result && findings.length === 0 && result.findings.length > 0 && (
          <li className="px-2 py-3 text-xs text-text-2">No findings in this filter.</li>
        )}
        {findings.map((finding, i) => (
          <Finding
            key={`${finding.rule}-${finding.nodeId}-${finding.mode ?? ""}-${i}`}
            finding={finding}
            onOpen={open}
          />
        ))}
        {result?.skipped.includes("tap-target") && (
          <li className="px-2 pt-3 text-[11.5px] leading-4 text-text-fade">
            Tap targets are checked on phone sized pages (480 wide or less).
          </li>
        )}
      </ul>
    </div>
  );
}

function Pill({
  children,
  className,
  dot,
  hidden,
}: {
  children: ReactNode;
  className?: string;
  dot?: string;
  hidden?: boolean;
}) {
  if (hidden) return null;
  return (
    <span
      className={cn(
        "flex h-[22px] items-center gap-[5px] rounded-full px-2 text-[11.5px] leading-[14px] font-semibold",
        className,
      )}
    >
      {dot && <span className={cn("size-1.5 rounded-full", dot)} />}
      {children}
    </span>
  );
}

function Finding({ finding, onOpen }: { finding: AuditFinding; onOpen: (finding: AuditFinding) => void }) {
  const selected = useView((view) => view.selection.length === 1 && view.selection[0] === finding.nodeId);
  const head = finding.rule in HEAD_RULES;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(finding)}
        className={cn(
          "flex w-full gap-2 rounded-[8px] px-2 py-2 text-left hover:bg-hover",
          selected && !head && "bg-selected shadow-[inset_0_0_0_1px_var(--color-selected-line)] hover:bg-selected",
        )}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          <span className={cn("size-[7px] rounded-full", SEVERITY_DOT[finding.severity])} />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[12.5px] leading-4 font-semibold text-text">{finding.message}</span>
          <span className="text-[11.5px] leading-4 text-text-2">{finding.hint}</span>
          <span className="truncate font-mono text-[11px] leading-[14px] text-accent-text">
            {head ? "Page SEO" : finding.nodeName}
          </span>
        </span>
      </button>
    </li>
  );
}
