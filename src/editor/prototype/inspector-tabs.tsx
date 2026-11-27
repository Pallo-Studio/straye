import { Tooltip } from "@straye/ui";
import { useEditor } from "../store";
import { PlayIcon } from "./icons";
import { present } from "./panel";

// The play button in the inspector's top bar. The Prototype tab itself is one of the right panel's tabs
// (panels/right-tabs.tsx).

export function PresentTopButton() {
  const store = useEditor();
  return (
    <Tooltip label="Present" shortcut="Ctrl Alt Enter">
      <button
        type="button"
        aria-label="Present"
        onClick={() => present(store)}
        className="flex size-7 shrink-0 items-center justify-center rounded-[8px] text-text hover:bg-tray"
      >
        <PlayIcon size={14} />
      </button>
    </Tooltip>
  );
}
