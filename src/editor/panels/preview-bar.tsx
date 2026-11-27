import { Button, useToast } from "@straye/ui";
import { useEffect } from "react";
import { useCollab, useCollabView } from "../collab";
import type { EditorStore } from "../store";
import { restoreChosen } from "./history";

// Over the canvas while a version is previewed: what is showing, and the two ways out. Esc goes back to the
// current version too.

export function PreviewBar({ store }: { store: EditorStore }) {
  const collab = useCollab();
  const toast = useToast();
  const preview = useCollabView((view) => view.preview);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      collab.set({ preview: null });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [collab]);

  if (!preview) return null;
  const canRestore = !store.view.readOnly;
  return (
    <div
      role="status"
      className="pointer-events-auto flex max-w-[calc(100%-24px)] items-center gap-3 rounded-md bg-card py-1.5 pr-1.5 pl-3.5 text-[13px] leading-4 text-text shadow-popup"
    >
      <span className="min-w-0 truncate">
        <span className="text-text-2">Viewing </span>
        <span className="font-semibold">{preview.title}</span>
        <span className="text-text-2"> · {preview.when}. Read only.</span>
      </span>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => collab.set({ preview: null })}>
          Back to current
        </Button>
        {canRestore && (
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              restoreChosen(store, collab, preview)
                .then((said) => {
                  collab.set({ preview: null });
                  toast(said);
                })
                .catch((error: unknown) =>
                  toast(error instanceof Error ? error.message : "Restoring didn't work.", { tone: "error" }),
                );
            }}
          >
            Restore this version
          </Button>
        )}
      </div>
    </div>
  );
}
