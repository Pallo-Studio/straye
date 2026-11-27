import { Button, cn, Menu, MenuPopup, MenuTrigger, Segmented } from "@straye/ui";
import { type ReactNode, useSyncExternalStore } from "react";
import { CloseIcon, GridIcon, ListIcon, PlusIcon } from "../icons";
import type { FileView } from "./file-actions";
import { MoveToItems } from "./file-menu";

/** The dashboard page header: a 26 px title (or breadcrumb) on the left, controls on the right. */
export function PageHeader({
  title,
  subtitle,
  children,
}: {
  title: ReactNode;
  subtitle?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <div className="flex min-w-0 max-w-[640px] flex-col gap-1 max-md:px-1">
        <h1 className="flex min-w-0 items-center gap-2 text-[26px] leading-8 font-semibold tracking-page">{title}</h1>
        {subtitle && <p className="text-sm leading-[18px] text-text-2">{subtitle}</p>}
      </div>
      {/* Mobile is for looking (07 Mobile): the board has no controls in the header. */}
      {children && <div className="flex flex-wrap items-center gap-2.5 max-md:hidden">{children}</div>}
    </div>
  );
}

/** The main column: 36 px / 48 px padding on desktop, the mobile board's 16 px gutters below 768 px. */
export function Page({ children, gap = 28 }: { children: ReactNode; gap?: number }) {
  return (
    <main style={{ gap }} className="flex min-w-0 flex-1 flex-col px-12 py-9 max-md:px-4 max-md:pt-0 max-md:pb-8">
      {children}
    </main>
  );
}

export type View = "grid" | "list";

/** Choices made on this page load, for when storage is blocked and as the newest word on each page. */
const chosen = new Map<string, View>();
const viewListeners = new Set<() => void>();

function subscribeView(listener: () => void) {
  viewListeners.add(listener);
  return () => {
    viewListeners.delete(listener);
  };
}

function savedView(key: string, fallback: View): View {
  const picked = chosen.get(key);
  if (picked) return picked;
  try {
    const saved = localStorage.getItem(`canvas-view:${key}`);
    if (saved === "grid" || saved === "list") return saved;
  } catch {
    // Storage blocked, or no window: the default holds for this visit.
  }
  return fallback;
}

/**
 * Grid or list, remembered per browser for each page. The server renders these pages too, without the browser's
 * storage, so the page hydrates with the default and then shows the saved choice (React reads the server snapshot
 * while hydrating, so the two never disagree); a page opened from another one reads the saved choice at once.
 */
export function useView(key: string, fallback: View): [View, (view: View) => void] {
  const view = useSyncExternalStore(
    subscribeView,
    () => savedView(key, fallback),
    () => fallback,
  );
  return [
    view,
    (next) => {
      chosen.set(key, next);
      for (const listener of viewListeners) listener();
      try {
        localStorage.setItem(`canvas-view:${key}`, next);
      } catch {
        // As above.
      }
    },
  ];
}

export function ViewToggle({ view, onChange }: { view: View; onChange: (view: View) => void }) {
  return (
    <Segmented
      label="View"
      value={view}
      onChange={onChange}
      options={[
        { value: "grid", label: "Grid view", icon: <GridIcon /> },
        { value: "list", label: "List view", icon: <ListIcon /> },
      ]}
    />
  );
}

export function NewFileButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <Button variant="primary" onClick={onClick} disabled={disabled} className="pr-3.5 pl-3">
      <PlusIcon />
      New file
    </Button>
  );
}

/**
 * The floating batch bar (Files, multi-select): a dark chip at the bottom centre with the count and the actions
 * that make sense for several files at once.
 */
export function BatchBar({
  files,
  onClear,
  onDuplicate,
  onArchive,
  onUnarchive,
  onDelete,
  canEdit,
}: {
  files: FileView[];
  onClear: () => void;
  onDuplicate?: () => void;
  onArchive?: () => void;
  /** In the Archive: bring the selection back. */
  onUnarchive?: () => void;
  onDelete?: () => void;
  canEdit: boolean;
}) {
  if (files.length === 0) return null;
  const locked = files.some((file) => file.isScratchpad);
  const chip =
    "flex h-8 cursor-pointer items-center rounded-[8px] px-2.5 text-[13.5px] leading-[18px] tracking-ui text-white outline-none hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white/60 disabled:cursor-default disabled:opacity-40 data-[popup-open]:bg-white/10";
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-11 z-40 flex justify-center px-4 md:left-[248px]">
      <div
        role="toolbar"
        aria-label="Selected files"
        className="pointer-events-auto flex h-11 items-center gap-1 rounded-[14px] bg-toast pr-1.5 pl-4 shadow-chip"
      >
        <span className="pr-2.5 text-[13.5px] leading-[18px] font-semibold tracking-ui whitespace-nowrap text-white">
          {files.length} selected
        </span>
        {canEdit && (
          <>
            {onArchive && (
              <Menu>
                <MenuTrigger className={chip} disabled={locked}>
                  Move to…
                </MenuTrigger>
                <MenuPopup side="top" align="start" sideOffset={10}>
                  <MoveToItems files={files} onMoved={onClear} />
                </MenuPopup>
              </Menu>
            )}
            {onDuplicate && (
              <button type="button" className={chip} onClick={onDuplicate}>
                Duplicate
              </button>
            )}
            {onArchive && (
              <button type="button" className={chip} onClick={onArchive} disabled={locked}>
                Archive
              </button>
            )}
            {onUnarchive && (
              <button type="button" className={chip} onClick={onUnarchive}>
                Unarchive
              </button>
            )}
            {onDelete && (
              <button type="button" className={chip} onClick={onDelete} disabled={locked}>
                Delete
              </button>
            )}
          </>
        )}
        <button
          type="button"
          aria-label="Clear selection"
          onClick={onClear}
          className={cn(chip, "w-8 justify-center px-0 text-white/60 hover:text-white")}
        >
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}
