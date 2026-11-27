import { type MouseEvent, useEffect, useRef, useState } from "react";
import { hasMod, isTyping } from "~/lib/platform";
import type { FileView } from "./file-actions";

const selectable = (file: FileView) => !file.isScratchpad && file.archivedAt === null;

/**
 * File-browser selection. A plain click opens the file, as it always has: opening is what a click is for nearly every
 * time. Ctrl or Cmd click toggles a file into the selection and Shift click selects a range; once a selection exists,
 * plain clicks keep toggling until Escape or the batch bar's close clears it. Viewers have no batch actions, so every
 * click opens for them.
 */
export function useFileSelection(files: FileView[] | undefined, editable: boolean, open: (file: FileView) => void) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const picked = (files ?? []).filter((file) => selected.has(file._id));
  const clear = () => {
    setSelected(new Set());
    anchor.current = null;
  };

  useEffect(() => {
    if (!files) return;
    const visible = new Set<string>(files.filter(selectable).map((file) => file._id));
    setSelected((current) => {
      const next = new Set([...current].filter((id) => visible.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [files]);

  const toggle = (file: FileView) => {
    if (!editable || !selectable(file)) return;
    anchor.current = file._id;
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(file._id)) next.delete(file._id);
      else next.add(file._id);
      return next;
    });
  };
  const pick = (file: FileView, event: MouseEvent) => {
    if (!editable || !selectable(file)) {
      open(file);
      return;
    }
    if (event.shiftKey && anchor.current) {
      const list = files ?? [];
      const from = list.findIndex((item) => item._id === anchor.current);
      const to = list.findIndex((item) => item._id === file._id);
      if (from >= 0 && to >= 0) {
        const range = list.slice(Math.min(from, to), Math.max(from, to) + 1).filter(selectable);
        setSelected((current) => new Set([...(hasMod(event) ? current : []), ...range.map((item) => item._id)]));
        return;
      }
    }
    if (hasMod(event) || event.shiftKey || selected.size > 0) toggle(file);
    else open(file);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target) || document.querySelector('[role="dialog"], [role="menu"]')) return;
      if (event.key === "Escape") {
        setSelected(new Set());
        anchor.current = null;
      }
      if (editable && hasMod(event) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        setSelected(new Set((files ?? []).filter(selectable).map((file) => file._id)));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [files, editable]);

  return { selected, picked, pick, toggle, clear };
}
