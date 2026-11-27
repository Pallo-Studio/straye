import { useState } from "react";
import { Seg } from "../panels/controls";
import { useEditor } from "../store";
import { type CopyMetadata, copyMetadata, selectedPage, setCopyMetadata } from "./copy";

// The Export section's choice of what copied React carries of a page's head, shown when one page is selected.

const OPTIONS: { value: CopyMetadata; label: string }[] = [
  { value: "none", label: "Markup" },
  { value: "next", label: "Next.js" },
  { value: "tanstack", label: "TanStack" },
];

export function CopyHeadRow({ ids }: { ids: string[] }) {
  const store = useEditor();
  const [choice, setChoice] = useState<CopyMetadata>(copyMetadata);
  if (!selectedPage(store, ids)) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between text-xs leading-4">
        <span className="text-text-fade">React page head</span>
        <span className="text-[11px] leading-[14px] text-text-fade">HTML always has it</span>
      </div>
      <Seg
        label="React page head"
        options={OPTIONS}
        value={choice}
        onChange={(value) => {
          setChoice(value);
          setCopyMetadata(value);
        }}
      />
    </div>
  );
}
