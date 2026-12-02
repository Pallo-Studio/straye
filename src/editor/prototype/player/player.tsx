import { Menu } from "@base-ui/react/menu";
import {
  breakpointFrames,
  DEFAULT_TRANSITION,
  DEVICES,
  type NodeData,
  pagePathOf,
  px,
  resolveSeo,
  seoPage,
  type TextLink,
  type ThemeMode,
} from "@straye/doc";
import { cn } from "@straye/ui";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type * as Y from "yjs";
import { NodeView } from "../../canvas/node-view";
import { useCollab } from "../../collab";
import { CommentsLayer, type Thread } from "../../comments/layer";
import { ThreadPopover } from "../../comments/thread";
import { EmbedPointers } from "../../embeds/rive-layer";
import { EMBED_EVENT, type EmbedEventDetail } from "../../embeds/rive-player";
import { ensureFonts, primaryFamily } from "../../fonts";
import { CheckIcon, ChevronDown, LinkIcon, MoonIcon, SunIcon } from "../../icons";
import { useMotionPlaying } from "../../motion/clock";
import { MotionClock } from "../../motion/motion-clock";
import { MotionPrototype } from "../../motion/triggers";
import { EditorContext, type EditorStore, useEditor, useTokens, useView } from "../../store";
import { TeamFonts } from "../../team-fonts";
import { VideoSound } from "../../video-fill/layer";
import { CommentIcon, PlayIcon, RestartIcon } from "../icons";
import { useCopyPrototypeLink } from "../share";
import { playOverlayIn, playScreenTransition, reversed, smartAnimate, snapshotLayers } from "./animate";
import { type OverlayEntry, PlayerEngine, type PlayerHost, type PlayerView, type Screen } from "./engine";

// Present mode (10 Prototyping, "Present / Phone flow with overlay"): the file's own HTML rendering of one frame at a
// time, in its device, with its interactions running. Real hover and press, overlays, transitions and smart animate;
// shaders keep animating because they are the canvas's own layers. Members can comment on what they see.

type Size = { width: number; height: number };

const STAGE_PADDING = 32;

export function Player({
  ydoc,
  shell = null,
  loadPage,
  pageId,
  startFrameId,
  preview: initialPreview,
  onClose,
  closeLabel = "Close",
  teamFonts,
}: {
  ydoc: Y.Doc;
  /** A paged file's shell doc, when `ydoc` is the page's own (packages/doc shell.ts). */
  shell?: Y.Doc | null;
  /** A paged file's other pages, for links to frames on them. */
  loadPage?: (pageId: string) => Promise<Y.Doc>;
  pageId: string;
  startFrameId: string;
  preview: ThemeMode;
  onClose?: () => void;
  closeLabel?: string;
  /** Outside the editor (a shared prototype), the team's uploaded fonts load here: by share link when signed out. */
  teamFonts?: { shareSlug?: string };
}) {
  // The loader can be a new function each render; the player keeps the latest without starting over.
  const loader = useRef(loadPage);
  loader.current = loadPage;
  const canLoad = !!loadPage;
  const engine = useMemo(
    () =>
      new PlayerEngine(
        ydoc,
        pageId,
        startFrameId,
        shell,
        canLoad ? (id) => loader.current?.(id) ?? Promise.reject(new Error("This page can't be loaded here.")) : null,
      ),
    [ydoc, pageId, startFrameId, shell, canLoad],
  );
  useEffect(() => {
    engine.resume();
    return () => engine.dispose();
  }, [engine]);
  const view = useSyncExternalStore(engine.subscribe, () => engine.view);
  const [preview, setPreview] = useState<ThemeMode>(initialPreview);
  const store = engine.store;
  useEffect(() => {
    store.set({ preview });
  }, [store, preview]);
  // Dev only, like __editor: lets browser QA drive and read the player.
  useEffect(() => {
    if (import.meta.env.DEV) (window as unknown as { __player?: PlayerEngine }).__player = engine;
  }, [engine]);

  return (
    <EditorContext.Provider value={store}>
      <PageHead frameId={view.screen.frameId} />
      <PlayerFonts pageId={pageId} />
      {teamFonts && <TeamFonts shareSlug={teamFonts.shareSlug} />}
      <div
        className="fixed inset-0 z-[60] flex flex-col bg-[#1D1D1D] text-[#EDEDEF]"
        data-player
        role="dialog"
        aria-label="Prototype"
      >
        <PlayerBar
          engine={engine}
          view={view}
          preview={preview}
          onPreview={setPreview}
          onClose={onClose}
          closeLabel={closeLabel}
        />
        {/* Present mode is the site: clips play with the sound their fills ask for. */}
        <VideoSound.Provider value>
          {/* And animations with the prototype trigger play here, as the screen shows. */}
          <MotionPrototype.Provider value>
            {/* Embeds take the pointer, so a Rive state machine's hover and click listeners work. */}
            <EmbedPointers.Provider value>
              <Stage key={view.generation} engine={engine} view={view} onClose={onClose} />
            </EmbedPointers.Provider>
          </MotionPrototype.Provider>
        </VideoSound.Provider>
      </div>
    </EditorContext.Provider>
  );
}

function PlayerBar({
  engine,
  view,
  preview,
  onPreview,
  onClose,
  closeLabel,
}: {
  engine: PlayerEngine;
  view: PlayerView;
  preview: ThemeMode;
  onPreview: (mode: ThemeMode) => void;
  onClose?: () => void;
  closeLabel: string;
}) {
  const store = engine.store;
  const collab = useCollab();
  const tool = useView((v) => v.tool);
  useView((v) => v.layoutTick);
  const flows = engine.flows();
  // The frame showing: a breakpoint's name says which width is playing.
  const frame = store.node(engine.shown(view.screen.frameId));
  const flowName = flows.find((flow) => flow.id === (view.history[0]?.frameId ?? view.screen.frameId))?.name;
  const commenting = tool === "comment";
  // The flow and the frame's name give way to the buttons, each down to a few letters and an ellipsis. On a phone
  // there's no room for the name beside them: it gets a row of its own under them, so it reads whole.
  return (
    <div className="shrink-0 bg-[#141414] text-xs leading-4 shadow-[inset_0_-1px_0_rgb(255_255_255/0.08)]">
      <div className="flex h-12 items-center gap-2 pr-2.5 pl-3.5 max-sm:gap-1 max-sm:pr-1.5 max-sm:pl-2.5">
        <Menu.Root>
          <Menu.Trigger className="flex h-7 min-w-[4.5rem] items-center gap-1.5 rounded-[8px] bg-white/[0.07] px-2 outline-none hover:bg-white/[0.11] data-[popup-open]:bg-white/[0.11]">
            <span className="shrink-0 text-[#5E9BEB]">
              <PlayIcon size={11} filled />
            </span>
            <span className="min-w-0 max-w-[180px] truncate font-semibold">{flowName ?? "Prototype"}</span>
            <span className="shrink-0 text-[#A1A1A8]">
              <ChevronDown size={10} stroke={2.2} />
            </span>
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner side="bottom" align="start" sideOffset={6} className="z-[70] outline-none">
              <Menu.Popup className="min-w-[220px] rounded-[12px] bg-[#19191C] p-[5px] text-[#EDEDEF] shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_16px_40px_-12px_rgb(0_0_0/0.7)] outline-none">
                {flows.length === 0 && <div className="px-2 py-1.5 text-xs text-[#A1A1A8]">No flows on this page</div>}
                {flows.map((flow) => (
                  <Menu.Item
                    key={flow.id}
                    onClick={() => engine.restart(flow.id)}
                    className="flex h-7 cursor-default items-center gap-1 rounded-[7px] pr-2 pl-1.5 text-[12.5px] leading-4 outline-none data-[highlighted]:bg-white/[0.08]"
                  >
                    <span className="flex w-4 text-[#5E9BEB]">{flowName === flow.name && <CheckIcon size={11} />}</span>
                    <span className="flex-1 truncate">{flow.name}</span>
                    <span className="pl-3 text-[#8C8C93]">{store.node(flow.id)?.name}</span>
                  </Menu.Item>
                ))}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        <span className="min-w-[5em] truncate text-[#A1A1A8] max-sm:hidden" title={frame?.name} data-player-frame>
          {frame?.name}
        </span>
        <div className="flex-1" />
        <BarButton label="Restart" shortcut="R" onClick={() => engine.restart()}>
          <RestartIcon />
          <span className="max-sm:hidden">Restart</span>
        </BarButton>
        <div className="flex h-7 rounded-[8px] bg-white/[0.07] p-0.5 max-sm:hidden">
          {(["fit", "actual"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={view.scale === mode}
              onClick={() => engine.setScale(mode)}
              className={cn(
                "flex h-6 items-center rounded-[6px] px-2",
                view.scale === mode ? "bg-white/[0.14] font-semibold" : "text-[#A1A1A8] hover:text-[#EDEDEF]",
              )}
            >
              {mode === "fit" ? "Fit" : "100%"}
            </button>
          ))}
        </div>
        <BarButton
          label={preview === "dark" ? "Show light tokens" : "Show dark tokens"}
          onClick={() => onPreview(preview === "dark" ? "light" : "dark")}
        >
          {preview === "dark" ? <MoonIcon size={14} /> : <SunIcon size={14} />}
        </BarButton>
        {collab.teamMember && <ShareButton frameId={view.history[0]?.frameId ?? view.screen.frameId} />}
        {collab.member && (
          <BarButton
            label={commenting ? "Stop commenting" : "Comment"}
            shortcut="C"
            active={commenting}
            onClick={() => store.set({ tool: commenting ? "move" : "comment" })}
          >
            <CommentIcon />
          </BarButton>
        )}
        {onClose && (
          <BarButton label={closeLabel} shortcut="Esc" onClick={onClose}>
            <span>{closeLabel}</span>
            <span className="font-mono text-[#8C8C93] max-sm:hidden">Esc</span>
          </BarButton>
        )}
      </div>
      <div className="-mt-1.5 truncate px-3.5 pb-2.5 text-[#A1A1A8] sm:hidden" title={frame?.name}>
        {frame?.name}
      </div>
    </div>
  );
}

function BarButton({
  label,
  shortcut,
  active,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={shortcut ? `${label} (${shortcut})` : label}
      onClick={onClick}
      className={cn(
        "flex h-7 shrink-0 items-center gap-1.5 rounded-[8px] px-2 max-sm:px-1.5",
        active ? "bg-accent text-white" : "hover:bg-white/[0.08]",
      )}
    >
      {children}
    </button>
  );
}

/** The device a frame is shown in, from its presentation settings. */
function deviceOf(node: NodeData | undefined) {
  const id = node?.presentation?.device;
  return id && id !== "none" ? DEVICES[id] : null;
}

const BEZEL = { phone: 12, tablet: 18, desktop: 0, none: 0 } as const;

function Stage({ engine, view, onClose }: { engine: PlayerEngine; view: PlayerView; onClose?: () => void }) {
  const store = engine.store;
  // Motion paused (the zoom menu's Play motion, reduced motion, a hidden tab) holds every animation (motion/clock.ts).
  const playing = useMotionPlaying();
  // Only team members comment; for a visitor C does nothing.
  const member = useCollab().member;
  useView((v) => v.layoutTick);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const containers = useRef(new Map<number, HTMLElement>());
  const [stage, setStage] = useState<Size>({ width: 1200, height: 800 });
  const [measured, setMeasured] = useState<Size | null>(null);
  // The frame as designed holds the presentation settings; the one drawn may be one of its breakpoints.
  const designed = store.node(view.screen.frameId);
  // On a phone the phone is the device: no bezel and no margin, the screen fills the stage.
  const compact = stage.width < 600;
  const padding = compact ? 0 : STAGE_PADDING;
  const room = {
    width: Math.max(stage.width - padding * 2, 100),
    height: Math.max(stage.height - padding * 2, 100),
  };
  // A responsive design on a phone plays at the phone's own width rather than in a device it was set to show in.
  const responsive = breakpointFrames(store.doc, view.screen.frameId).length > 1;
  const device = compact && responsive ? null : deviceOf(designed);
  // The screen's width picks the breakpoint: the device's, else the room the stage has.
  engine.width = Math.round(device ? device.width : room.width);
  const shownId = engine.shown(view.screen.frameId);
  const frame = store.node(shownId);
  useLayoutEffect(() => engine.publishWidth());

  useLayoutEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    const update = () => setStage({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The frame's drawn size (fit content frames have no width or height in their styles).
  useLayoutEffect(() => {
    const element = store.elements.get(shownId);
    const next = element ? { width: element.offsetWidth, height: element.offsetHeight } : null;
    setMeasured((current) =>
      next && (current?.width !== next.width || current?.height !== next.height) ? next : current,
    );
  });

  const frameSize: Size = measured ?? {
    width: px(frame?.styles.width) ?? 1440,
    height: px(frame?.styles.height) ?? 900,
  };
  const bezel = device && !compact ? BEZEL[device.kind] : 0;
  // The viewport: the device's screen, or the frame itself; a frame taller than the stage scrolls at its width.
  let scale: number;
  let viewport: Size;
  if (device) {
    viewport = { width: device.width, height: device.height };
    scale =
      view.scale === "actual"
        ? 1
        : Math.min((room.width - bezel * 2) / device.width, (room.height - bezel * 2) / device.height, 2);
  } else if (view.scale === "actual") {
    scale = 1;
    viewport = { width: frameSize.width, height: Math.min(frameSize.height, room.height) };
  } else {
    const byWidth = Math.min(room.width / frameSize.width, 1);
    if (frameSize.height * byWidth > room.height) {
      // Taller than the stage at that width: show it at full width and scroll.
      const whole = Math.min(room.width / frameSize.width, room.height / frameSize.height);
      scale = frameSize.height > frameSize.width * 1.15 ? byWidth : whole;
      viewport = { width: frameSize.width, height: Math.min(frameSize.height, room.height / scale) };
    } else {
      scale = Math.min(room.width / frameSize.width, room.height / frameSize.height, 1);
      viewport = frameSize;
    }
  }

  const host = useMemo<PlayerHost>(
    () => ({
      container: (key) => containers.current.get(key) ?? null,
      snapshot: (root) => snapshotLayers(engine.store, root, scaleRef.current),
      scale: () => scaleRef.current,
      viewport: () => viewportRef.current,
    }),
    [engine],
  );
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  engine.host = host;

  const registerContainer = useCallback((key: number, element: HTMLElement | null) => {
    if (element) containers.current.set(key, element);
    else containers.current.delete(key);
  }, []);

  // After delay timers start with the first screen; the engine re-arms them as screens change.
  useEffect(() => {
    engine.armTimers();
  }, [engine]);

  // A variant change waiting to tween its layers, once the new variant has rendered. Each one plays once: React's
  // development double run would otherwise measure the layers mid tween and plan from the wrong boxes.
  const morphed = useRef<PlayerView["morph"]>(null);
  useLayoutEffect(() => {
    const morph = view.morph;
    if (!morph || morphed.current === morph) return;
    morphed.current = morph;
    const element = morph.container.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(morph.scope)}"]`);
    engine.finishMorph();
    if (element && morph.transition.type !== "instant")
      void smartAnimate(store, element, morph.snapshot, morph.transition, scale);
  });

  // Keys: Esc closes an overlay, then the player; R restarts; left and right step through flows; any key a
  // layer listens for goes to it first.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("input, textarea, [contenteditable]")) return;
      if (event.ctrlKey || event.metaKey) return;
      if (engine.key(event.key)) return event.preventDefault();
      if (event.key === "Escape") {
        event.preventDefault();
        if (engine.store.view.tool === "comment") return engine.store.set({ tool: "move" });
        if (engine.view.overlays.length) return engine.closeOverlay();
        onClose?.();
        return;
      }
      if (event.key === "r" || event.key === "R") return engine.restart();
      if (event.key === "ArrowRight") return engine.stepFlow(1);
      if (event.key === "ArrowLeft") return engine.stepFlow(-1);
      if ((event.key === "c" || event.key === "C") && member && engine.store.view.tool !== "comment")
        return engine.store.set({ tool: "comment" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine, onClose, member]);

  const backdrop = designed?.presentation?.background ?? "#1D1D1D";
  const deviceKind = compact ? "none" : (device?.kind ?? "none");
  const screenRadius = deviceKind === "phone" ? 40 : deviceKind === "tablet" ? 22 : 0;

  return (
    <div
      ref={stageRef}
      data-player-stage
      className={cn("relative min-h-0 flex-1", view.scale === "actual" ? "overflow-auto" : "overflow-hidden")}
      style={{ background: backdrop }}
      data-motion-paused={playing ? undefined : ""}
    >
      <MotionClock />
      <div className="flex min-h-full min-w-full items-center justify-center" style={{ padding }}>
        <DeviceFrame kind={deviceKind} bezel={bezel}>
          <div
            ref={viewportRef}
            data-player-viewport
            className="relative overflow-hidden"
            style={{
              width: viewport.width * scale,
              height: viewport.height * scale,
              borderRadius: screenRadius,
            }}
          >
            <div
              className="absolute top-0 left-0 origin-top-left"
              style={{ width: viewport.width, height: viewport.height, transform: `scale(${scale})` }}
            >
              <Screens
                engine={engine}
                view={view}
                viewport={viewport}
                register={registerContainer}
                stageRef={stageRef}
                scale={scale}
              />
              <Overlays engine={engine} view={view} viewport={viewport} register={registerContainer} />
              <Hotspots engine={engine} hint={view.hint} viewportRef={viewportRef} scale={scale} />
            </div>
          </div>
        </DeviceFrame>
      </div>
      <PlayerComments engine={engine} view={view} />
      <HintToast hint={view.hint} />
    </div>
  );
}

function DeviceFrame({ kind, bezel, children }: { kind: string; bezel: number; children: ReactNode }) {
  if (kind === "phone" || kind === "tablet")
    return (
      <div
        data-device={kind}
        className="relative shrink-0 bg-[#0B0B0C] shadow-[0_0_0_1.5px_#3A3A3F,0_30px_80px_-20px_rgb(0_0_0/0.67)]"
        style={{ padding: bezel, borderRadius: kind === "phone" ? 52 : 34 }}
      >
        {children}
      </div>
    );
  return <div className="shrink-0 shadow-[0_30px_80px_-24px_rgb(0_0_0/0.6)]">{children}</div>;
}

/** The world styles the canvas gives its layers: fonts, and tokens in the theme being previewed. */
function useWorldStyle(left: number, top: number): CSSProperties {
  const tokens = useTokens();
  const preview = useView((view) => view.preview);
  return useMemo(() => {
    const style: Record<string, string | number> = {
      position: "absolute",
      left: -left,
      top: -top,
      fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
      fontSize: "16px",
      lineHeight: "normal",
      letterSpacing: "normal",
      color: "#000000",
    };
    for (const token of tokens) style[`--${token.name}`] = preview === "dark" ? token.dark : token.light;
    return style as CSSProperties;
  }, [tokens, preview, left, top]);
}

function Screens({
  engine,
  view,
  viewport,
  register,
  stageRef,
  scale,
}: {
  engine: PlayerEngine;
  view: PlayerView;
  viewport: Size;
  register: (key: number, element: HTMLElement | null) => void;
  stageRef: React.RefObject<HTMLDivElement | null>;
  scale: number;
}) {
  const layers: { screen: Screen; leaving: boolean }[] = [];
  const leaving = view.leaving && view.leaving.transition.type !== "smartAnimate" ? view.leaving : null;
  if (leaving) layers.push({ screen: leaving, leaving: true });
  layers.push({ screen: view.screen, leaving: false });
  return (
    <>
      {layers.map(({ screen, leaving: isLeaving }) => (
        <ScreenLayer
          key={screen.key}
          engine={engine}
          screen={screen}
          viewport={viewport}
          register={register}
          interactive={!isLeaving}
          stageRef={stageRef}
          scale={scale}
          entering={!isLeaving ? view.leaving : null}
        />
      ))}
    </>
  );
}

/**
 * One screen: a scroll container the size of the viewport holding the frame. Layers set to stay fixed (or sticky)
 * are held in place as it scrolls, frames set to scroll their overflow get scrollbars, and pointer events become
 * the prototype's triggers.
 */
function ScreenLayer({
  engine,
  screen,
  viewport,
  register,
  interactive,
  stageRef,
  scale,
  entering,
}: {
  engine: PlayerEngine;
  screen: Screen;
  viewport: Size;
  register: (key: number, element: HTMLElement | null) => void;
  interactive: boolean;
  stageRef: React.RefObject<HTMLDivElement | null>;
  scale: number;
  entering: PlayerView["leaving"];
}) {
  const store = engine.store;
  const tick = useView((view) => view.layoutTick);
  const ref = useRef<HTMLDivElement | null>(null);
  // A responsive design draws the breakpoint for the screen's width.
  const frameId = engine.shown(screen.frameId);
  const frame = store.node(frameId);
  const world = useWorldStyle(px(frame?.styles.left) ?? 0, px(frame?.styles.top) ?? 0);

  const setRef = useCallback(
    (element: HTMLDivElement | null) => {
      ref.current = element;
      register(screen.key, element);
    },
    [register, screen.key],
  );

  useEmbedEvents(ref, engine, interactive);

  // Scroll behaviour, applied to the rendered layers (the doc's styles stay as designed).
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-applied whenever the layers re-render.
  useLayoutEffect(() => {
    const container = ref.current;
    if (!container) return;
    applyScrollBehaviour(store, container, frameId);
    pin(store, container, frameId);
    if (interactive) syncCamera(store, container, stageRef.current, frameId, scale);
  }, [tick, scale, interactive, frameId]);

  // Plays the way in, once, when this screen arrives (a ref, so React's development double run doesn't play it
  // again over the first, measuring layers mid tween).
  const played = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per screen.
  useLayoutEffect(() => {
    const container = ref.current;
    if (!container || !entering || played.current) return;
    played.current = true;
    const transition = entering.reverse ? reversed(entering.transition) : entering.transition;
    if (transition.type === "smartAnimate") {
      if (entering.snapshot) void smartAnimate(store, container, entering.snapshot, transition, scale);
      engine.finishLeaving();
      return;
    }
    const old = engine.host?.container(entering.key) ?? null;
    void playScreenTransition(container, old, transition, viewport.width, viewport.height).then(() =>
      engine.finishLeaving(),
    );
  }, []);

  if (!frame) return null;
  return (
    <div
      ref={setRef}
      data-player-screen={frameId}
      className={cn("absolute inset-0 overflow-auto [scrollbar-width:none]", !interactive && "pointer-events-none")}
      style={{ width: viewport.width, height: viewport.height }}
      onScroll={(event) => {
        pin(store, event.currentTarget, frameId);
        if (interactive) syncCamera(store, event.currentTarget, stageRef.current, frameId, scale);
      }}
      {...(interactive ? triggerHandlers(engine) : {})}
    >
      <div className="relative">
        <div data-world style={world}>
          <NodeView id={frameId} />
        </div>
      </div>
    </div>
  );
}

/**
 * Events the embeds on a screen or overlay report (embeds/rive-player.ts) as the prototype's embedEvent triggers, on
 * the layer holding the embed.
 */
function useEmbedEvents(ref: React.RefObject<HTMLElement | null>, engine: PlayerEngine, interactive: boolean) {
  useEffect(() => {
    const container = ref.current;
    if (!container || !interactive) return;
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<EmbedEventDetail>).detail;
      if (detail) engine.embedEvent(detail.nodeId, detail.name, event.target as Element);
    };
    container.addEventListener(EMBED_EVENT, onEvent);
    return () => container.removeEventListener(EMBED_EVENT, onEvent);
  }, [ref, engine, interactive]);
}

/** The layers under an event, deepest first, up to the screen or overlay it happened in. */
function layerPath(target: EventTarget | null, until: Element): { ids: string[]; deepest: Element | null } {
  const ids: string[] = [];
  let deepest: Element | null = null;
  let element = target as Element | null;
  while (element && element !== until) {
    const id = (element as HTMLElement).dataset?.nodeId;
    if (id) {
      ids.push(id);
      deepest ??= element;
    }
    element = element.parentElement;
  }
  return { ids, deepest };
}

/** Pointer events on a screen or overlay, as the prototype's click, hover and press triggers. */
function triggerHandlers(engine: PlayerEngine) {
  const commenting = () => engine.store.view.tool === "comment";
  return {
    onClick: (event: React.MouseEvent<HTMLElement>) => {
      if (commenting()) return;
      // An inline link in a text (@straye/doc rich-text.ts) goes where it points before anything the layer does.
      const linked = (event.target as Element).closest?.<HTMLElement>("[data-link]");
      if (linked && event.currentTarget.contains(linked) && followLink(engine, linked.dataset.link ?? "")) return;
      const { ids } = layerPath(event.target, event.currentTarget);
      const anchor = anchorFor(event.target, event.currentTarget, ids, engine);
      // A click an embed takes (its state machine's listeners) isn't a misclick.
      const embed = (event.target as Element).matches?.("canvas[data-embed-layer]");
      if (!engine.click(ids, anchor) && !embed) engine.misclick();
    },
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
      if (commenting() || event.pointerType === "touch") return;
      const { ids } = layerPath(event.target, event.currentTarget);
      engine.hover(ids, event.target as Element);
    },
    onPointerLeave: () => engine.hover([], null),
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if (commenting() || event.button !== 0) return;
      const { ids } = layerPath(event.target, event.currentTarget);
      if (engine.press(ids, event.target as Element)) {
        const lift = () => {
          window.removeEventListener("pointerup", lift);
          window.removeEventListener("pointercancel", lift);
          engine.lift();
        };
        window.addEventListener("pointerup", lift);
        window.addEventListener("pointercancel", lift);
      }
    },
  };
}

/**
 * Follows an inline link: a frame of the file (or a URL that is one of its pages' paths) is navigated to like a
 * prototype link; any other URL opens in a new tab, so the prototype stays open. False when it goes nowhere.
 */
function followLink(engine: PlayerEngine, raw: string): boolean {
  let link: TextLink;
  try {
    link = JSON.parse(raw) as TextLink;
  } catch {
    return false;
  }
  const store = engine.store;
  const frameOf = (id: string) => store.path(id)[0];
  if (link.nodeId && store.node(link.nodeId)) {
    const frame = frameOf(link.nodeId);
    if (frame) engine.navigate(frame, { ...DEFAULT_TRANSITION });
    return !!frame;
  }
  const href = link.href?.trim();
  if (!href || href.startsWith("#")) return false;
  if (href.startsWith("/")) {
    const path = href.split(/[?#]/)[0];
    for (const page of store.pages())
      for (const id of store.childIds(null, page.id)) {
        const node = store.node(id);
        if (node?.type === "frame" && !node.breakpoint && pagePathOf(node) === path) {
          engine.navigate(id, { ...DEFAULT_TRANSITION });
          return true;
        }
      }
  }
  window.open(href, "_blank", "noopener,noreferrer");
  return true;
}

/** The element of the layer whose interaction fires, for overlays placed next to it. */
function anchorFor(target: EventTarget | null, until: Element, ids: string[], engine: PlayerEngine): Element | null {
  let element = target as Element | null;
  while (element && element !== until) {
    const id = (element as HTMLElement).dataset?.nodeId;
    if (id && (engine.store.node(id)?.interactions ?? []).length) return element;
    element = element.parentElement;
  }
  return ids.length ? (target as Element) : null;
}

/** Frames set to scroll their overflow get scrollbars (hidden, like a phone's) while presenting. */
function applyScrollBehaviour(store: EditorStore, container: HTMLElement, frameId: string) {
  for (const element of Array.from(container.querySelectorAll<HTMLElement>("[data-node-id]"))) {
    const id = element.dataset.nodeId ?? "";
    if (id === frameId) continue;
    const overflow = store.node(id)?.scroll?.overflow;
    if (!overflow) continue;
    element.style.overflowX = overflow === "horizontal" || overflow === "both" ? "auto" : "hidden";
    element.style.overflowY = overflow === "vertical" || overflow === "both" ? "auto" : "hidden";
    element.style.scrollbarWidth = "none";
  }
}

/**
 * Fixed layers stay where they are as the screen scrolls, drawn above the rest; sticky ones scroll until they reach
 * the top, then stay. Done with `translate`, which leaves the layer's own transform alone.
 */
function pin(store: EditorStore, container: HTMLElement, frameId: string) {
  const frameElement = container.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(frameId)}"]`);
  if (!frameElement) return;
  for (const element of Array.from(frameElement.querySelectorAll<HTMLElement>("[data-node-id]"))) {
    const position = store.node(element.dataset.nodeId)?.scroll?.position;
    if (position !== "fixed" && position !== "sticky") continue;
    let top = 0;
    for (let at: HTMLElement | null = element; at && at !== frameElement; at = at.offsetParent as HTMLElement | null)
      top += at.offsetTop;
    const dy = position === "fixed" ? container.scrollTop : Math.max(0, container.scrollTop - top);
    const dx = position === "fixed" ? container.scrollLeft : 0;
    element.style.translate = dx || dy ? `${dx}px ${dy}px` : "";
    element.style.zIndex = "10";
    if (getComputedStyle(element).position === "static") element.style.position = "relative";
  }
}

/**
 * Points the fork's camera at the screen as it is drawn, so comment pins (which work in canvas coordinates) land on
 * the layers they belong to, and new comments record where they were made on the canvas.
 */
function syncCamera(
  store: EditorStore,
  container: HTMLElement,
  stage: HTMLElement | null,
  frameId: string,
  scale: number,
) {
  const frame = store.node(frameId);
  const element = container.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(frameId)}"]`);
  if (!stage || !frame || !element) return;
  store.viewport = stage;
  const box = element.getBoundingClientRect();
  const origin = stage.getBoundingClientRect();
  const camera = {
    x: box.left - origin.left - (px(frame.styles.left) ?? 0) * scale,
    y: box.top - origin.top - (px(frame.styles.top) ?? 0) * scale,
    zoom: scale,
  };
  const current = store.view.camera;
  if (current.x !== camera.x || current.y !== camera.y || current.zoom !== camera.zoom) store.set({ camera });
}

function Overlays({
  engine,
  view,
  viewport,
  register,
}: {
  engine: PlayerEngine;
  view: PlayerView;
  viewport: Size;
  register: (key: number, element: HTMLElement | null) => void;
}) {
  return (
    <>
      {view.overlays.map((overlay, index) => (
        <OverlayLayer
          key={overlay.key}
          engine={engine}
          overlay={overlay}
          viewport={viewport}
          register={register}
          top={index === view.overlays.length - 1}
        />
      ))}
    </>
  );
}

function overlayPosition(overlay: OverlayEntry, size: Size, viewport: Size): { left: number; top: number } {
  const center = { left: (viewport.width - size.width) / 2, top: (viewport.height - size.height) / 2 };
  switch (overlay.settings.position) {
    case "topLeft":
      return { left: 0, top: 0 };
    case "topCenter":
      return { left: center.left, top: 0 };
    case "topRight":
      return { left: viewport.width - size.width, top: 0 };
    case "bottomLeft":
      return { left: 0, top: viewport.height - size.height };
    case "bottomCenter":
      return { left: center.left, top: viewport.height - size.height };
    case "bottomRight":
      return { left: viewport.width - size.width, top: viewport.height - size.height };
    case "manual": {
      const anchor = overlay.anchor ?? { x: 0, y: 0 };
      return { left: anchor.x + (overlay.settings.offset?.x ?? 0), top: anchor.y + (overlay.settings.offset?.y ?? 0) };
    }
    default:
      return center;
  }
}

function OverlayLayer({
  engine,
  overlay,
  viewport,
  register,
  top,
}: {
  engine: PlayerEngine;
  overlay: OverlayEntry;
  viewport: Size;
  register: (key: number, element: HTMLElement | null) => void;
  top: boolean;
}) {
  const store = engine.store;
  useView((view) => view.layoutTick);
  const frameId = engine.shown(overlay.frameId);
  const frame = store.node(frameId);
  const world = useWorldStyle(px(frame?.styles.left) ?? 0, px(frame?.styles.top) ?? 0);
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<Size>({
    width: px(frame?.styles.width) ?? 320,
    height: px(frame?.styles.height) ?? 480,
  });
  useLayoutEffect(() => {
    const element = store.elements.get(frameId);
    if (!element) return;
    const next = { width: element.offsetWidth, height: element.offsetHeight };
    setSize((current) => (current.width === next.width && current.height === next.height ? current : next));
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: plays once, when the overlay opens.
  useLayoutEffect(() => {
    if (ref.current) playOverlayIn(ref.current, overlay.transition, viewport.width, viewport.height);
  }, []);
  const setRef = useCallback(
    (element: HTMLDivElement | null) => {
      ref.current = element;
      register(overlay.key, element);
    },
    [register, overlay.key],
  );
  useEmbedEvents(ref, engine, true);
  if (!frame) return null;
  const at = overlayPosition(overlay, size, viewport);
  return (
    <div className="absolute inset-0 z-20" data-player-overlay={frameId}>
      <div
        className="absolute inset-0"
        data-overlay-backdrop
        style={{ background: overlay.settings.background ?? "transparent" }}
        onClick={() => {
          if (top && overlay.settings.closeOnOutside && store.view.tool !== "comment") engine.closeOverlay();
        }}
      />
      <div
        ref={setRef}
        className="absolute overflow-hidden"
        style={{ left: at.left, top: at.top, width: size.width, height: size.height }}
        {...triggerHandlers(engine)}
      >
        <div data-world style={world}>
          <NodeView id={frameId} />
        </div>
      </div>
    </div>
  );
}

/** After a misclick, every layer that does something on click lights up for a moment (Figma's hotspot hints). */
function Hotspots({
  engine,
  hint,
  viewportRef,
  scale,
}: {
  engine: PlayerEngine;
  hint: number;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  scale: number;
}) {
  const [boxes, setBoxes] = useState<{ key: string; x: number; y: number; width: number; height: number }[]>([]);
  useEffect(() => {
    if (!hint) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const origin = viewport.getBoundingClientRect();
    const next: typeof boxes = [];
    for (const id of engine.hotspots()) {
      for (const element of Array.from(viewport.querySelectorAll<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`))) {
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        next.push({
          key: `${id}:${next.length}`,
          x: (box.left - origin.left) / scale,
          y: (box.top - origin.top) / scale,
          width: box.width / scale,
          height: box.height / scale,
        });
      }
    }
    setBoxes(next);
    const timer = setTimeout(() => setBoxes([]), 1100);
    return () => clearTimeout(timer);
  }, [hint, engine, viewportRef, scale]);
  if (!boxes.length) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-30" data-player-hotspots>
      {boxes.map((box) => (
        <div
          key={box.key}
          className="absolute rounded-[4px] bg-[#296FF0]/20 shadow-[0_0_0_2px_#5E9BEB]"
          style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
        />
      ))}
    </div>
  );
}

function HintToast({ hint }: { hint: number }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!hint) return;
    setShown(true);
    const timer = setTimeout(() => setShown(false), 1800);
    return () => clearTimeout(timer);
  }, [hint]);
  if (!shown) return null;
  return (
    <div className="pointer-events-none absolute bottom-7 left-1/2 flex h-9 -translate-x-1/2 items-center gap-2 rounded-full bg-white px-3.5 text-[13px] leading-4 text-[#1D1D1D] shadow-[0_12px_32px_-10px_rgb(0_0_0/0.5)]">
      <span className="size-2 rounded-full bg-[#296FF0]" />
      Click a highlighted area to move on
    </div>
  );
}

/** While commenting (members only): pins on what is showing, and a click places a new one. */
function PlayerComments({ engine, view }: { engine: PlayerEngine; view: PlayerView }) {
  const collab = useCollab();
  const store = engine.store;
  // The frames drawn: for a responsive design, the breakpoint at this width.
  const roots = [view.screen.frameId, ...view.overlays.map((overlay) => overlay.frameId)]
    .map((id) => engine.shown(id))
    .join(" ");
  const showing = useMemo(() => {
    const ids = new Set<string>();
    const add = (id: string) => {
      ids.add(id);
      for (const child of store.childIds(id)) add(child);
    };
    for (const root of roots.split(" ")) add(root);
    return ids;
  }, [store, roots]);
  const only = useCallback((thread: Thread) => !!thread.nodeId && showing.has(thread.nodeId), [showing]);
  // Like Figma, comments show while commenting and stay out of the way of playing.
  const commenting = useView((v) => v.tool === "comment");
  if (!collab.member || !commenting) return null;
  return (
    <>
      <CommentsLayer only={only} />
      <ThreadPopover />
    </>
  );
}

/**
 * The tab's title and meta description while a page plays: its page SEO (seo.ts; a breakpoint's base design's), as
 * the site would set them, put back when the player closes.
 */
function PageHead({ frameId }: { frameId: string }) {
  const store = useEditor();
  useView((view) => view.docTick);
  const node = store.node(frameId);
  const seo = node ? resolveSeo(seoPage(store.doc, frameId)) : null;
  const title = seo?.title ?? "";
  const description = seo?.description ?? "";
  useEffect(() => {
    const before = document.title;
    let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    const added = !meta;
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "description";
      document.head.appendChild(meta);
    }
    const content = meta.content;
    return () => {
      document.title = before;
      if (added) meta?.remove();
      else if (meta) meta.content = content;
    };
  }, []);
  useEffect(() => {
    if (title) document.title = title;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (meta) meta.content = description;
  }, [title, description]);
  return null;
}

/** Loads the Google Fonts the page's layers and tokens use, as the editor's FontLoader does. */
function PlayerFonts({ pageId }: { pageId: string }) {
  const store = useEditor();
  const pageFonts = useSyncExternalStore(
    store.subscribe,
    () => store.fontFamilies(pageId),
    () => store.fontFamilies(pageId),
  );
  const tokens = useTokens();
  useEffect(() => {
    const families = new Set<string>(["Inter", ...pageFonts]);
    for (const token of tokens) {
      if (token.type !== "fontFamily") continue;
      for (const value of [token.light, token.dark]) {
        const family = primaryFamily(value);
        if (family) families.add(family);
      }
    }
    ensureFonts(families);
  }, [pageFonts, tokens]);
  return null;
}
function ShareButton({ frameId }: { frameId: string }) {
  const copy = useCopyPrototypeLink();
  return (
    <BarButton label="Copy the prototype link" onClick={() => void copy(frameId)}>
      <span className="sm:hidden">
        <LinkIcon size={14} />
      </span>
      <span className="max-sm:hidden">Share</span>
    </BarButton>
  );
}
