import { cn, Tooltip } from "@straye/ui";
import { type ReactNode, useEffect, useRef } from "react";
import { placeImage } from "../clipboard";
import { useCollab } from "../collab";
import { CommentIcon } from "../comments/icons";
import { IconsButton } from "../icon-library/panel";
import { FrameIcon, HandIcon, ImageIcon, MoveToolIcon, PenToolIcon, RectangleIcon, TextGlyph } from "../icons";
import { ShadersButton } from "../shaders/picker";
import { type Tool, useEditor, useView } from "../store";

// The tool rail (03 Editor, 5IT-0): a 44 px column between the left panel and the canvas.

/** Fired by the Place image shortcut. */
export const PLACE_IMAGE = "straye:place-image";

const TOOLS: { tool: Tool; label: string; key: string; icon: ReactNode; edits: boolean }[] = [
  { tool: "move", label: "Move", key: "V", icon: <MoveToolIcon />, edits: false },
  { tool: "hand", label: "Hand", key: "H", icon: <HandIcon />, edits: false },
  { tool: "frame", label: "Frame", key: "F", icon: <FrameIcon />, edits: true },
  { tool: "rectangle", label: "Rectangle", key: "R", icon: <RectangleIcon />, edits: true },
  { tool: "pen", label: "Pen", key: "P", icon: <PenToolIcon />, edits: true },
  { tool: "text", label: "Text", key: "T", icon: <TextGlyph />, edits: true },
  { tool: "comment", label: "Comment", key: "C", icon: <CommentIcon />, edits: false },
];

export function ToolRail() {
  const store = useEditor();
  const current = useView((view) => view.tool);
  const readOnly = useView((view) => view.readOnly);
  const fileInput = useRef<HTMLInputElement | null>(null);

  // Ctrl Shift K opens the same picker.
  useEffect(() => {
    const open = () => fileInput.current?.click();
    window.addEventListener(PLACE_IMAGE, open);
    return () => window.removeEventListener(PLACE_IMAGE, open);
  }, []);
  const member = useCollab().member;
  const tools = TOOLS.filter((tool) => (!readOnly || !tool.edits) && (member || tool.tool !== "comment"));

  return (
    <nav
      aria-label="Tools"
      className="flex h-full w-11 shrink-0 flex-col items-center gap-1 bg-card pt-2 shadow-[inset_-1px_0_0_var(--color-border)] max-sm:hidden"
    >
      {tools.map((tool, i) => (
        <div key={tool.tool} className="flex flex-col items-center gap-1">
          {i === 2 && <span className="my-0.5 h-px w-5 bg-border" />}
          <Tooltip label={tool.label} shortcut={tool.key} side="right">
            <button
              type="button"
              aria-label={tool.label}
              aria-pressed={current === tool.tool}
              onClick={() => {
                store.set({ tool: tool.tool });
                if (tool.tool === "comment") store.setSettings({ comments: true });
              }}
              className={cn(
                "flex size-8 items-center justify-center rounded-[9px] transition-colors",
                current === tool.tool ? "bg-accent text-white" : "text-text-2 hover:bg-hover hover:text-text",
              )}
            >
              {tool.icon}
            </button>
          </Tooltip>
        </div>
      ))}
      {!readOnly && (
        <>
          <span className="my-0.5 h-px w-5 bg-border" />
          <Tooltip label="Place image" shortcut="Ctrl Shift K" side="right">
            <button
              type="button"
              aria-label="Place image"
              onClick={() => fileInput.current?.click()}
              className="flex size-8 items-center justify-center rounded-[9px] text-text-2 hover:bg-hover hover:text-text"
            >
              <ImageIcon />
            </button>
          </Tooltip>
          <ShadersButton />
          <IconsButton />
          <input
            ref={fileInput}
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml"
            className="hidden"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              void (async () => {
                for (const file of files) await placeImage(store, file);
              })().catch((error: unknown) => store.onError?.(error));
            }}
          />
        </>
      )}
    </nav>
  );
}
