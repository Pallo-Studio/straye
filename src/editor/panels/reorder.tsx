import { cn } from "@straye/ui";
import { type ReactNode, useState } from "react";
import { GripIcon } from "../icons";

// Drag to reorder a panel's list (fills, shadows, filters): a grip at the start of each
// row drags it, the row under the pointer shows a line where it would land, and the drop moves it there.

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item === undefined) return list;
  next.splice(Math.max(0, Math.min(next.length, to)), 0, item);
  return next;
}

/** Where a dragged row lands: before or after the row it is over, counted without the dragged row. */
export function dropIndex(from: number, over: number, after: boolean): number {
  const target = over + (after ? 1 : 0);
  return from < target ? target - 1 : target;
}

type Drag = { from: number; over: number | null; after: boolean };

export function useReorder() {
  const [drag, setDrag] = useState<Drag | null>(null);
  return {
    /**
     * Wraps one row: the grip, the row's content, and the drop line. A plain function (called, not rendered as a
     * component), so the rows keep their state, like an open colour picker, while the list changes.
     */
    row: (index: number, children: ReactNode, onMove: (from: number, to: number) => void, disabled?: boolean) => {
      const spot = drag && drag.over === index && drag.from !== index ? (drag.after ? "after" : "before") : null;
      return (
        <div
          key={index}
          data-reorder-row={index}
          className={cn("relative flex min-w-0 items-center gap-1", drag?.from === index && "opacity-50")}
          onDragOver={(event) => {
            if (!drag) return;
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            const after = event.clientY > box.top + box.height / 2;
            if (drag.over !== index || drag.after !== after) setDrag({ ...drag, over: index, after });
          }}
          onDrop={(event) => {
            event.preventDefault();
            if (drag && drag.over !== null) {
              const to = dropIndex(drag.from, drag.over, drag.after);
              if (to !== drag.from) onMove(drag.from, to);
            }
            setDrag(null);
          }}
        >
          {spot && (
            <span
              className={cn(
                "pointer-events-none absolute right-0 left-0 h-0.5 rounded-full bg-accent",
                spot === "before" ? "-top-1" : "-bottom-1",
              )}
            />
          )}
          {!disabled && (
            <span
              draggable
              role="button"
              tabIndex={-1}
              aria-label="Drag to reorder"
              title="Drag to reorder"
              className="-ml-1.5 flex h-7 w-3 shrink-0 cursor-grab items-center justify-center text-text-3 hover:text-text-2"
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/x-straye-reorder", String(index));
                const row = event.currentTarget.closest("[data-reorder-row]");
                if (row) event.dataTransfer.setDragImage(row, 8, 14);
                setDrag({ from: index, over: null, after: false });
              }}
              onDragEnd={() => setDrag(null)}
            >
              <GripIcon size={10} />
            </span>
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">{children}</div>
        </div>
      );
    },
  };
}
