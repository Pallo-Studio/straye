import { Menu } from "@base-ui/react/menu";
import { cn, Tooltip } from "@straye/ui";
import { type ReactNode, useDeferredValue, useEffect, useState } from "react";
import { zoomStep, zoomTo100, zoomToFit, zoomToSelection } from "../actions";
import { useCollab } from "../collab";
import { CommentsButton } from "../comments/panel";
import { CheckIcon, ChevronDown, EyeIcon } from "../icons";
import { InspectPanel } from "../inspect/panel";
import { useReducedMotion } from "../motion/clock";
import { usePresence } from "../presence";
import { PresentTopButton } from "../prototype/inspector-tabs";
import { PrototypePanel } from "../prototype/panel";
import { type ToggleSetting, useEditor, usePages, useView } from "../store";
import { AnimationSection } from "./animation-section";
import { BooleanSection } from "./boolean-section";
import { BreakpointOverridesSection, BreakpointsSection } from "./breakpoint-sections";
import { ColorField } from "./color-picker";
import { ComponentSections } from "./component-sections";
import { Section } from "./controls";
import { EmbedSection } from "./embed-section";
import { ExportSection } from "./export-section";
import {
  ConstraintsSection,
  FontFeaturesSection,
  GuidesSection,
  OtherStylesSection,
  TextDecorationSection,
  TextStrokeSection,
} from "./extra-sections";
import { FramePresets } from "./frame-presets";
import { GridItemSection, GridSection } from "./grid-sections";
import { BlendingSection, FlexSection, LayoutSection, RadiusSection } from "./layout-sections";
import {
  BorderSection,
  FillSection,
  FiltersSection,
  InnerShadowSection,
  OutlineSection,
  ShadowsSection,
} from "./paint-sections";
import { PresenceAvatars } from "./people";
import { RightTabs } from "./right-tabs";
import { SelectionColorsSection } from "./selection-colors-section";
import { PageSeoSection, SemanticsSection } from "./semantics-section";
import { SvgPaintSection } from "./svg-section";
import { FormattingSection, LinkSection, TextSection } from "./text-sections";
import { allPreserve, Conflicted, HiddenByPreserve, SceneSection, TransformSection } from "./transform-section";
import { InspectedSelection, useInspectedSelection } from "./use-selection";
import { VideoSection } from "./video-section";

// The right panel: the top bar (people here, zoom, share) above the inspector, whose sections follow the
// selected node's type. With nothing selected it shows the page.

export function Inspector() {
  const live = useView((view) => view.selection);
  const selection = useDeferredValue(live);
  // While the sections still show the previous selection, they take no clicks: an action there would land on the
  // layers just selected, not the ones on screen. It lasts until the deferred render commits, a frame or two.
  const stale = selection !== live;
  const tool = useView((view) => view.tool);
  const tab = useView((view) => view.rightTab);
  return (
    // Focus moving in here keeps a text in edit mode, so its selected characters can be styled (text-editor.tsx).
    <aside
      data-keeps-text-edit
      className="flex h-full w-[272px] shrink-0 flex-col bg-card shadow-[inset_1px_0_0_var(--color-border)] max-md:hidden"
    >
      <TopBar />
      <RightTabs />
      {tab === "inspect" ? (
        <InspectPanel />
      ) : (
        <div
          className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6", stale && "pointer-events-none")}
          aria-busy={stale || undefined}
        >
          {tab === "prototype" ? (
            <PrototypePanel />
          ) : tool === "frame" ? (
            <FramePresets />
          ) : selection.length === 0 ? (
            <PageSection />
          ) : (
            <InspectedSelection.Provider value={selection}>
              <NodeSections />
            </InspectedSelection.Provider>
          )}
        </div>
      )}
    </aside>
  );
}

function NodeSections() {
  const store = useEditor();
  const selection = useInspectedSelection();
  useView((view) => view.docTick);
  const nodes = selection.map((id) => store.node(id)).filter((node) => !!node);
  const text = nodes.every((node) => node?.type === "text");
  // Layers inside an instance take overrides of their styles only: constraints, guides and export settings are
  // the main's.
  const inInstance = nodes.some((node) => node?.source);
  // A frame keeping nested layers 3D can't have what would flatten them (Figma's rule, @straye/doc transform.ts).
  const preserve = allPreserve(nodes);
  return (
    <>
      <ComponentSections />
      <BreakpointsSection />
      <BreakpointOverridesSection />
      <LayoutSection />
      <TransformSection />
      <SceneSection />
      <AnimationSection />
      <Conflicted on={preserve}>
        <EmbedSection />
      </Conflicted>
      <GridItemSection />
      {!inInstance && <ConstraintsSection />}
      {!inInstance && <BooleanSection />}
      {text ? (
        <>
          <TextSection />
          <LinkSection />
          <FormattingSection />
          <FontFeaturesSection />
        </>
      ) : (
        <>
          <FlexSection />
          <GridSection />
          <RadiusSection />
        </>
      )}
      <SemanticsSection />
      <Conflicted on={preserve}>
        <BlendingSection />
      </Conflicted>
      <SvgPaintSection />
      {preserve ? (
        <HiddenByPreserve />
      ) : (
        <>
          <FillSection />
          {text ? (
            <>
              <TextDecorationSection />
              <TextStrokeSection />
            </>
          ) : (
            <>
              <OutlineSection />
              <BorderSection />
            </>
          )}
          <ShadowsSection />
          {!text && <InnerShadowSection />}
        </>
      )}
      <Conflicted on={preserve}>
        <FiltersSection />
      </Conflicted>
      <SelectionColorsSection />
      <OtherStylesSection />
      {!inInstance && <GuidesSection />}
      {!inInstance && <ExportSection />}
      <PageSeoSection />
      <Conflicted on={preserve}>
        <VideoSection />
      </Conflicted>
    </>
  );
}

/** The canvas's own colour, which a page without a background of its own shows: light grey, or near black in dark. */
const readCanvasColor = () =>
  typeof document === "undefined"
    ? ""
    : getComputedStyle(document.documentElement).getPropertyValue("--color-canvas").trim();

function useCanvasColor(): string {
  const [color, setColor] = useState(readCanvasColor);
  useEffect(() => {
    const update = () => setColor(readCanvasColor());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return color || "#F4F4F5";
}

function PageSection() {
  const store = useEditor();
  const pages = usePages();
  const pageId = useView((view) => view.pageId);
  const readOnly = useView((view) => view.readOnly);
  const canvas = useCanvasColor();
  const page = pages.find((candidate) => candidate.id === pageId);
  if (!page) return null;
  return (
    <Section title="Page">
      <ColorField
        value={page.background || canvas.toUpperCase()}
        disabled={readOnly}
        onChange={(value) => store.edit((doc) => doc.setPageBackground(page.id, value))}
      />
    </Section>
  );
}

function TopBar() {
  const presence = usePresence();
  const collab = useCollab();
  const readOnly = useView((view) => view.readOnly);
  return (
    <div className="flex h-12 shrink-0 items-center gap-1 pr-2.5 pl-3.5 shadow-[inset_0_-1px_0_var(--color-border)]">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {presence && (
          <PresenceAvatars
            me={{ name: presence.me.name, avatarUrl: presence.me.avatarUrl ?? null }}
            // The bar is 272 px: with the view only mark in it, two faces and a count are what fit.
            shown={readOnly ? 2 : 5}
          />
        )}
        {readOnly && (
          <Tooltip label="View only">
            <span
              role="img"
              aria-label="View only"
              className="flex h-6 shrink-0 items-center gap-1 rounded-full bg-tray px-2 text-text-2"
            >
              <EyeIcon size={13} />
            </span>
          </Tooltip>
        )}
      </div>
      <PresentTopButton />
      <CommentsButton />
      <ZoomMenu />
      {collab.guest ? null : collab.member ? (
        <Tooltip label="Share">
          <button type="button" onClick={() => collab.set({ sharing: true })} className={shareClass}>
            Share
          </button>
        </Tooltip>
      ) : (
        <a href={`/sign-in?redirect=${encodeURIComponent(window.location.pathname)}`} className={shareClass}>
          Sign in
        </a>
      )}
    </div>
  );
}

const shareClass =
  "flex h-7 items-center rounded-[8px] bg-primary px-[11px] text-[12.5px] leading-4 font-semibold text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.2),0_0_0_1px_var(--color-accent)]";

/** reducedMotionOnly: shown only while the system asks for reduced motion (motion/clock.ts). */
const TOGGLES: { key: ToggleSetting; label: string; shortcut?: string; reducedMotionOnly?: boolean }[][] = [
  [
    { key: "zoomCentersSelection", label: "Zoom centers selection" },
    { key: "numberKeysZoom", label: "Zoom using number keys" },
    { key: "invertZoom", label: "Invert zoom direction" },
    { key: "wheelZooms", label: "Scroll wheel zooms" },
    { key: "rightClickPan", label: "Right click to pan" },
  ],
  [
    { key: "pixelGrid", label: "Show pixel grid", shortcut: "Ctrl '" },
    { key: "snapToPixel", label: "Snap to pixel", shortcut: "Ctrl Shift '" },
    { key: "layoutGuides", label: "Layout guides", shortcut: "Shift G" },
    { key: "cursors", label: "Multiplayer cursors", shortcut: "Shift M" },
    { key: "deepSelection", label: "Use deep selection" },
  ],
  [
    { key: "comments", label: "Show comments", shortcut: "Shift C" },
    { key: "playMotion", label: "Play motion" },
    { key: "motionDespiteReducedMotion", label: "Play despite reduced motion", reducedMotionOnly: true },
    { key: "reduceAgentMotion", label: "Reduce agent animations" },
  ],
];

const rowClass =
  "flex h-7 cursor-default items-center gap-0 rounded-[8px] pr-2 text-[12.5px] leading-4 text-text outline-none select-none data-[highlighted]:bg-tray";

function MenuRow({
  children,
  shortcut,
  checked,
  onClick,
}: {
  children: ReactNode;
  shortcut?: string;
  checked?: boolean;
  onClick: () => void;
}) {
  const content = (
    <>
      <span className="flex w-[18px] shrink-0 justify-center text-accent">{checked && <CheckIcon size={12} />}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut && <span className="shrink-0 pl-3 text-xs leading-4 text-text-fade">{shortcut}</span>}
    </>
  );
  if (checked !== undefined) {
    return (
      <Menu.CheckboxItem
        className={cn(rowClass, "pl-2")}
        checked={checked}
        onCheckedChange={onClick}
        closeOnClick={false}
      >
        {content}
      </Menu.CheckboxItem>
    );
  }
  return (
    <Menu.Item className={cn(rowClass, "pl-2")} onClick={onClick}>
      {content}
    </Menu.Item>
  );
}

function ZoomMenu() {
  const store = useEditor();
  const zoom = useView((view) => view.camera.zoom);
  const settings = useView((view) => view.settings);
  const reducedMotion = useReducedMotion();
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label="Zoom"
        className="flex h-7 items-center gap-[3px] rounded-[8px] px-1.5 text-text outline-none hover:bg-tray data-[popup-open]:bg-tray"
      >
        <span className="font-mono text-xs leading-4">
          {zoom < 0.1 ? Math.round(zoom * 1000) / 10 : Math.round(zoom * 100)}%
        </span>
        <span className="text-text-2">
          <ChevronDown size={11} stroke={2} />
        </span>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={6} className="z-50 outline-none">
          <Menu.Popup className="w-[248px] rounded-[14px] bg-card p-[5px] shadow-[0_0_0_1px_var(--color-line-soft),0_1px_2px_rgb(14_18_27/0.06),0_12px_32px_-10px_rgb(14_18_27/0.22)] outline-none dark:shadow-popup">
            <MenuRow shortcut="Ctrl =" onClick={() => zoomStep(store, 1)}>
              Zoom in
            </MenuRow>
            <MenuRow shortcut="Ctrl -" onClick={() => zoomStep(store, -1)}>
              Zoom out
            </MenuRow>
            <MenuRow shortcut="Shift 0" onClick={() => zoomTo100(store)}>
              Zoom to 100%
            </MenuRow>
            <MenuRow shortcut="Shift 1" onClick={() => zoomToFit(store)}>
              Zoom to fit
            </MenuRow>
            <MenuRow shortcut="Shift 2" onClick={() => zoomToSelection(store)}>
              Zoom to selection
            </MenuRow>
            {TOGGLES.map((group) => (
              <div key={group[0]?.key}>
                <div className="px-2 py-1">
                  <div className="h-px bg-border" />
                </div>
                {group.map((toggle) =>
                  toggle.reducedMotionOnly && !reducedMotion ? null : (
                    <MenuRow
                      key={toggle.key}
                      shortcut={toggle.shortcut}
                      checked={settings[toggle.key]}
                      onClick={() => store.setSettings({ [toggle.key]: !store.view.settings[toggle.key] })}
                    >
                      {toggle.label}
                    </MenuRow>
                  ),
                )}
              </div>
            ))}
            <div className="px-2 py-1">
              <div className="h-px bg-border" />
            </div>
            <MenuRow shortcut="Ctrl Shift ?" onClick={() => store.set({ hotkeys: true })}>
              Keyboard shortcuts
            </MenuRow>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
