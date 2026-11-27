import { Button, Modal } from "@straye/ui";
import { useEffect, useRef, useState } from "react";
import { DEFAULT_SETTINGS, useEditor, useView } from "../store";
import { NumberField } from "./controls";

// Nudge settings… (in the file menu): how far the arrow keys move a layer, and how far with Shift. Saved with the
// other editor settings in this browser.

export function NudgeSettingsDialog() {
  const store = useEditor();
  const open = useView((view) => view.nudgeSettings);
  const settings = useView((view) => view.settings);
  const [small, setSmallState] = useState(settings.nudgeSmall);
  const [large, setLargeState] = useState(settings.nudgeLarge);
  // Enter in a field commits it and submits the form in the same keypress, before React re-renders, so the save
  // reads the latest values from refs rather than from this render.
  const latest = useRef({ small, large });
  const setSmall = (value: number) => {
    latest.current.small = value;
    setSmallState(value);
  };
  const setLarge = (value: number) => {
    latest.current.large = value;
    setLargeState(value);
  };
  useEffect(() => {
    if (open) {
      const { nudgeSmall, nudgeLarge } = store.view.settings;
      latest.current = { small: nudgeSmall, large: nudgeLarge };
      setSmallState(nudgeSmall);
      setLargeState(nudgeLarge);
    }
  }, [open, store]);
  const close = () => store.set({ nudgeSettings: false });
  return (
    <Modal
      open={open}
      onOpenChange={(next) => store.set({ nudgeSettings: next })}
      title="Nudge settings"
      description="How far the arrow keys move a layer. Hold Shift for the large nudge."
      width={360}
      onSubmit={() => {
        store.setSettings({
          nudgeSmall: Math.max(0.01, latest.current.small),
          nudgeLarge: Math.max(0.01, latest.current.large),
        });
        close();
      }}
      actions={
        <>
          <Button
            variant="ghost"
            type="button"
            onClick={() => {
              setSmall(DEFAULT_SETTINGS.nudgeSmall);
              setLarge(DEFAULT_SETTINGS.nudgeLarge);
            }}
          >
            Reset
          </Button>
          <Button type="submit" variant="primary">
            Save
          </Button>
        </>
      }
    >
      <div className="flex gap-3">
        <div className="flex flex-1 flex-col gap-1.5 text-xs leading-4 text-text-2">
          Small nudge
          <NumberField value={small} min={0.01} step={1} suffix="px" onChange={setSmall} />
        </div>
        <div className="flex flex-1 flex-col gap-1.5 text-xs leading-4 text-text-2">
          Large nudge
          <NumberField value={large} min={0.01} step={1} suffix="px" onChange={setLarge} />
        </div>
      </div>
    </Modal>
  );
}
