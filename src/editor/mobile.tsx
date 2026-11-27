import { Menu } from "@base-ui/react/menu";
import { cn, useToast } from "@straye/ui";
import { type ReactNode, useEffect, useState } from "react";
import { ChevronLeftIcon } from "~/components/icons";
import { zoomAt } from "./actions";
import { useCollab } from "./collab";
import { CommentIcon } from "./comments/icons";
import { useThreads } from "./comments/layer";
import { CheckIcon } from "./icons";
import { useCopyLink } from "./panels/share-dialog";
import { type EditorStore, useEditor, usePages, useView } from "./store";

// Files on a phone (07 Mobile, 7PH-0): view only. A header with the file and its page (tap to switch pages), the
// canvas with one finger to pan and two to pinch zoom, and a sheet that says editing is for a computer, with
// Copy link and Comment.

const PHONE = "(max-width: 639px)";

export function useIsPhone(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && window.matchMedia(PHONE).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE);
    const change = () => setPhone(query.matches);
    change();
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  return phone;
}

/** Touch pans and pinch zooms the canvas, and never selects or moves anything. */
export function useTouchGestures(store: EditorStore, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let canvas: HTMLElement | null = null;
    const points = new Map<number, { x: number; y: number }>();
    let last: { x: number; y: number; distance: number } | null = null;

    const summary = () => {
      const list = Array.from(points.values());
      const x = list.reduce((sum, point) => sum + point.x, 0) / list.length;
      const y = list.reduce((sum, point) => sum + point.y, 0) / list.length;
      const [a, b] = list;
      const distance = a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
      return { x, y, distance };
    };

    const down = (event: PointerEvent) => {
      if (event.pointerType !== "touch") return;
      // Pins open their threads; the comment tool places comments.
      if ((event.target as Element | null)?.closest?.("[data-comment-pin]")) return;
      if (store.view.tool === "comment" && points.size === 0) return;
      event.stopPropagation();
      points.set(event.pointerId, { x: event.clientX, y: event.clientY });
      last = summary();
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType !== "touch" || !points.has(event.pointerId)) return;
      event.stopPropagation();
      points.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const next = summary();
      if (last) {
        const { camera } = store.view;
        store.set({ camera: { ...camera, x: camera.x + next.x - last.x, y: camera.y + next.y - last.y } });
        if (points.size >= 2 && last.distance > 0 && next.distance > 0) {
          const origin = canvas?.getBoundingClientRect() ?? { left: 0, top: 0 };
          zoomAt(store, store.view.camera.zoom * (next.distance / last.distance), {
            x: next.x - origin.left,
            y: next.y - origin.top,
          });
        }
      }
      last = next;
    };
    const up = (event: PointerEvent) => {
      if (!points.delete(event.pointerId)) return;
      event.stopPropagation();
      last = points.size ? summary() : null;
    };

    const attach = () => {
      canvas = store.viewport;
      if (!canvas) return requestAnimationFrame(attach);
      canvas.addEventListener("pointerdown", down, true);
      canvas.addEventListener("pointermove", move, true);
      canvas.addEventListener("pointerup", up, true);
      canvas.addEventListener("pointercancel", up, true);
    };
    const frame = attach();
    return () => {
      if (typeof frame === "number") cancelAnimationFrame(frame);
      canvas?.removeEventListener("pointerdown", down, true);
      canvas?.removeEventListener("pointermove", move, true);
      canvas?.removeEventListener("pointerup", up, true);
      canvas?.removeEventListener("pointercancel", up, true);
    };
  }, [store, enabled]);
}

export function PhoneHeader({ name, onBack }: { name: ReactNode; onBack: () => void }) {
  const store = useEditor();
  const collab = useCollab();
  const pages = usePages();
  const pageId = useView((view) => view.pageId);
  const threads = useThreads();
  const page = pages.find((candidate) => candidate.id === pageId);
  const unread = threads.some((thread) => thread.unread && !thread.resolved);
  return (
    <header className="flex shrink-0 items-center gap-2.5 bg-canvas px-4 pt-1.5 pb-3">
      <button type="button" aria-label="Back to files" onClick={onBack} className={squareClass}>
        <ChevronLeftIcon size={16} />
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <div className="flex min-w-0 text-[15px] leading-[18px] font-semibold tracking-ui text-text">{name}</div>
        <Menu.Root>
          <Menu.Trigger className="flex min-w-0 items-center gap-1 text-left text-[12.5px] leading-4 text-text-2 outline-none">
            <span className="truncate">View only · {page?.name ?? "Page"}</span>
            {pages.length > 1 && (
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" aria-hidden className="shrink-0">
                <path d="m6 9 6 6 6-6" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
              </svg>
            )}
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner side="bottom" align="start" sideOffset={8} className="z-50 outline-none">
              <Menu.Popup className="min-w-[220px] rounded-[14px] bg-card p-[5px] shadow-popup outline-none">
                {pages.map((candidate) => (
                  <Menu.Item
                    key={candidate.id}
                    onClick={() => store.setPage(candidate.id)}
                    className="flex h-10 items-center gap-2 rounded-[9px] px-2.5 text-[15px] leading-[18px] text-text outline-none data-[highlighted]:bg-tray"
                  >
                    <span className="flex w-4 shrink-0 text-accent">{candidate.id === pageId && <CheckIcon />}</span>
                    <span className="truncate">{candidate.name}</span>
                  </Menu.Item>
                ))}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </div>
      {collab.member && (
        <button
          type="button"
          aria-label={unread ? "Comments, unread" : "Comments"}
          onClick={() => collab.togglePanel("comments")}
          className={cn(squareClass, "relative")}
        >
          <CommentIcon size={16} />
          {unread && <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-accent" />}
        </button>
      )}
    </header>
  );
}

const squareClass =
  "flex size-9 shrink-0 items-center justify-center rounded-control bg-card text-text shadow-[0_0_0_1px_var(--color-line-soft)]";

export function PhoneSheet() {
  const store = useEditor();
  const collab = useCollab();
  const toast = useToast();
  const copyShareLink = useCopyLink();
  const tool = useView((view) => view.tool);
  const copy = () => {
    if (collab.teamMember) return void copyShareLink();
    void navigator.clipboard.writeText(window.location.href).then(
      () => toast("Link copied."),
      () => toast("Couldn't copy the link.", { tone: "error" }),
    );
  };
  return (
    <div className="flex shrink-0 flex-col gap-3 rounded-t-[24px] bg-card px-4 pt-4 pb-[max(34px,env(safe-area-inset-bottom))] shadow-[0_0_0_1px_var(--color-line-soft),0_-8px_24px_-12px_rgb(14_18_27/0.18)]">
      <span className="h-1 w-9 self-center rounded-full bg-border-strong" />
      <p className="text-center text-sm leading-5 tracking-ui text-text-2">
        {tool === "comment"
          ? "Tap where you want to comment."
          : collab.member
            ? "Editing works on a computer. Here you can look, zoom and comment."
            : "Editing works on a computer. Here you can look and zoom."}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={copy}
          className="flex h-11 flex-1 items-center justify-center rounded-md bg-control text-[15px] leading-[18px] font-semibold text-text shadow-secondary"
        >
          Copy link
        </button>
        {collab.member ? (
          <button
            type="button"
            onClick={() => {
              const placing = store.view.tool === "comment";
              store.set({ tool: placing ? "move" : "comment" });
              if (!placing) store.setSettings({ comments: true });
              collab.set({ draft: null });
            }}
            className="flex h-11 flex-1 items-center justify-center rounded-md bg-primary text-[15px] leading-[18px] font-semibold text-white shadow-primary"
          >
            {tool === "comment" ? "Cancel" : "Comment"}
          </button>
        ) : (
          <a
            href={`/sign-in?redirect=${encodeURIComponent(window.location.pathname)}`}
            className="flex h-11 flex-1 items-center justify-center rounded-md bg-primary text-[15px] leading-[18px] font-semibold text-white shadow-primary"
          >
            Sign in
          </a>
        )}
      </div>
    </div>
  );
}
