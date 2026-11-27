import { useState } from "react";
import { cameraFor } from "../actions";
import { ChevronDown, ChevronRight } from "../icons";
import { useEditor, useView } from "../store";

// Frame presets (the frame tool's panel): with the Frame tool on, the inspector lists device and format sizes,
// and picking one adds an artboard of that size in empty space on the page.

type Preset = [name: string, width: number, height: number];

const PRESETS: { group: string; items: Preset[] }[] = [
  {
    group: "Phone",
    items: [
      ["iPhone 18 Pro", 402, 874],
      ["iPhone 18 Pro Max", 440, 956],
      ["iPhone Duo", 466, 678],
      ["iPhone Duo unfolded", 890, 626],
      ["iPhone 17", 402, 874],
      ["iPhone Air", 420, 912],
      ["iPhone 16", 393, 852],
      ["iPhone 16 Plus", 430, 932],
      ["iPhone 16e", 390, 844],
      ["iPhone 13 mini", 375, 812],
      ["iPhone SE", 375, 667],
      ["Google Pixel 11", 412, 924],
      ["Pixel 11 Pro", 410, 914],
      ["Pixel 11 Pro XL", 448, 997],
      ["Pixel 11 Pro Fold", 791, 820],
    ],
  },
  {
    group: "Tablet",
    items: [
      ["iPad mini 8.3″", 744, 1133],
      ["iPad Air 11″", 820, 1180],
      ["iPad Air 13″", 1024, 1366],
      ["iPad Pro 11″", 834, 1210],
      ["iPad Pro 13″", 1032, 1376],
      ["Google Pixel Tablet", 1280, 800],
      ["Surface Pro 11", 1440, 960],
    ],
  },
  {
    group: "Desktop",
    items: [
      ["MacBook Air", 1280, 832],
      ["MacBook Pro 14″", 1512, 982],
      ["MacBook Pro 16″", 1728, 1117],
      ["iMac 24″", 2240, 1260],
      ["Studio Display 27″", 2560, 1440],
      ["Full HD", 1920, 1080],
      ["Wireframe", 1440, 1024],
    ],
  },
  {
    group: "Presentation",
    items: [
      ["Slide 16:9", 1920, 1080],
      ["Slide 4:3", 1024, 768],
    ],
  },
  {
    group: "Smartwatch",
    items: [
      ["Apple Watch Ultra 3", 211, 257],
      ["Apple Watch 46mm", 208, 248],
      ["Apple Watch 45mm", 198, 242],
      ["Apple Watch 44mm", 184, 224],
      ["Apple Watch 42mm", 187, 223],
      ["Apple Watch 41mm", 176, 215],
      ["Apple Watch 40mm", 162, 197],
    ],
  },
  {
    group: "Paper",
    items: [
      ["A4", 595, 842],
      ["A5", 420, 595],
      ["A6", 297, 420],
      ["Letter", 612, 792],
      ["Tabloid", 792, 1224],
    ],
  },
  {
    group: "Social media",
    items: [
      ["X post", 1200, 675],
      ["X header", 1500, 500],
      ["Facebook post", 1200, 630],
      ["Facebook cover", 820, 312],
      ["Instagram post", 1080, 1350],
      ["Instagram square", 1080, 1080],
      ["Instagram story", 1080, 1920],
      ["Dribbble shot", 1600, 1200],
      ["LinkedIn cover", 1584, 396],
      ["YouTube thumbnail", 1280, 720],
    ],
  },
];

export function FramePresets() {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const [open, setOpen] = useState<string | null>("Phone");
  if (readOnly) return null;
  const add = ([name, width, height]: Preset) => {
    store.checkpoint();
    const id = store.edit((doc) => doc.createArtboard(store.view.pageId, { name, styles: { width, height } }));
    store.checkpoint();
    if (!id) return;
    store.set({ tool: "move" });
    store.select([id]);
    // Bring the new artboard into view once it has been drawn.
    requestAnimationFrame(() => {
      const rect = store.rect(id);
      if (rect) store.set({ camera: cameraFor(store, rect, { maxZoom: store.view.camera.zoom }) });
    });
  };
  return (
    <section className="flex flex-col gap-0.5 px-2 pt-3 pb-3.5">
      <h3 className="px-1.5 pb-1.5 text-[12.5px] leading-4 font-semibold tracking-[-0.01em] text-text">Frame</h3>
      {PRESETS.map(({ group, items }) => (
        <div key={group} className="flex flex-col">
          <button
            type="button"
            aria-expanded={open === group}
            onClick={() => setOpen(open === group ? null : group)}
            className="flex h-7 items-center gap-1 rounded-[8px] px-1.5 text-left text-[12.5px] leading-4 text-text hover:bg-hover"
          >
            <span className="text-text-3">{open === group ? <ChevronDown /> : <ChevronRight />}</span>
            {group}
          </button>
          {open === group &&
            items.map((preset) => (
              <button
                key={preset[0]}
                type="button"
                onClick={() => add(preset)}
                className="flex h-7 items-center justify-between rounded-[8px] pr-2 pl-6 text-left text-[12.5px] leading-4 text-text hover:bg-hover"
              >
                <span className="truncate">{preset[0]}</span>
                <span className="shrink-0 pl-2 font-mono text-xs text-text-fade">
                  {preset[1]} × {preset[2]}
                </span>
              </button>
            ))}
        </div>
      ))}
    </section>
  );
}
