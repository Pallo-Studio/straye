import {
  ANIMATION_PRESETS,
  type Animation,
  type AnimationDirection,
  type AnimationFillMode,
  type AnimationTrigger,
  animationEnd,
  animationPreset,
  EASING_LABELS,
  EASING_NAMES,
  isAnimationEasing,
  normalizeAnimation,
} from "@straye/doc";
import { useState } from "react";
import { ChevronDown, ChevronRight, MinusIcon, PlusIcon } from "../icons";
import { type EditorStore, useKeyframes } from "../store";
import { EmptySection, IconAction, NumberField, Row, Section, SelectField, TextField, Toggle } from "./controls";
import { KeyframesDrawer } from "./keyframes-drawer";
import { useSelection } from "./use-selection";

// Animation (@straye/doc animation.ts): the CSS animations a layer plays, each a preset or the file's shared
// keyframes, with its timing, easing, trigger and the moment stills show (its poster time, the end state when
// empty). Every change writes the whole list to every selected layer (inside an instance, as an override) and
// starts the layer's animations again on the canvas, so the change can be seen. Edit CSS opens the shared keyframes.

const DIRECTIONS: { value: AnimationDirection; label: string }[] = [
  { value: "normal", label: "Normal" },
  { value: "reverse", label: "Reverse" },
  { value: "alternate", label: "Alternate" },
  { value: "alternate-reverse", label: "Alternate reverse" },
];

const FILLS: { value: AnimationFillMode; label: string }[] = [
  { value: "both", label: "Both" },
  { value: "forwards", label: "Forwards" },
  { value: "backwards", label: "Backwards" },
  { value: "none", label: "None" },
];

const TRIGGERS: { value: AnimationTrigger; label: string }[] = [
  { value: "load", label: "On load" },
  { value: "hover", label: "While hovered" },
  { value: "inView", label: "In view" },
  { value: "prototype", label: "In prototype" },
];

const CUSTOM = "custom";
const EASINGS = [
  ...EASING_NAMES.map((value) => ({ value: value as string, label: EASING_LABELS[value] })),
  { value: CUSTOM, label: "Custom" },
];

/** How long a field has to stay put before its layers' animations start again: one scrub restarts them once. */
const RESTART_AFTER_MS = 160;
const restarting = new WeakMap<EditorStore, { timer: ReturnType<typeof setTimeout>; ids: Set<string> }>();

/**
 * Starts the layers' CSS animations again on the canvas once the change has settled: their animation-name goes to
 * none and back, which the browser reads as new animations. While a field is scrubbed or typed into they keep playing
 * with each new value, and start over once, when it stops. Leaves play state to the canvas (paused motion, triggers).
 */
export function restartPreview(store: EditorStore, ids: string[]) {
  if (typeof requestAnimationFrame !== "function") return;
  const pending = restarting.get(store);
  if (pending) clearTimeout(pending.timer);
  const all = new Set([...(pending?.ids ?? []), ...ids]);
  const timer = setTimeout(() => {
    restarting.delete(store);
    requestAnimationFrame(() => {
      for (const id of all) {
        const element = store.elements.get(id);
        const name = element?.style.animationName;
        if (!element || !name) continue;
        element.style.animationName = "none";
        void element.offsetWidth;
        element.style.animationName = name;
      }
    });
  }, RESTART_AFTER_MS);
  restarting.set(store, { timer, ids: all });
}

/**
 * The entry after one field changes. Switching from one preset to another takes the new preset's timing (keeping
 * the trigger and poster time); anything else keeps the rest. Throws what normalizeAnimation says is wrong.
 */
export function changeAnimation(entry: Animation, patch: Partial<Animation>): Animation {
  const switching = patch.name !== undefined && patch.name !== entry.name;
  const base: Partial<Animation> =
    switching && animationPreset(patch.name as string) && animationPreset(entry.name)
      ? { trigger: entry.trigger, posterTime: entry.posterTime }
      : { ...entry };
  const next: Record<string, unknown> = { ...base, ...patch };
  for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
  return normalizeAnimation(next);
}

export function AnimationSection() {
  const { store, ids, nodes, readOnly } = useSelection();
  const keyframes = useKeyframes();
  const [open, setOpen] = useState(0);
  const [drawer, setDrawer] = useState<{ open: boolean; name: string | null }>({ open: false, name: null });
  if (!nodes.length) return null;
  const lists = nodes.map((node) => node.animation ?? []);
  const first = lists[0] ?? [];
  const mixed = lists.some((list) => JSON.stringify(list) !== JSON.stringify(first));
  const own = new Set(keyframes.map((entry) => entry.name));

  const write = (list: Animation[]) => {
    store.edit((doc) => doc.setAnimation(ids, list));
    restartPreview(store, ids);
  };
  const update = (index: number, patch: Partial<Animation>) => {
    const entry = first[index];
    if (!entry) return;
    try {
      write(first.map((current, i) => (i === index ? changeAnimation(entry, patch) : current)));
    } catch (error) {
      store.notify?.((error as Error).message);
    }
  };
  const add = () => {
    write([...first, normalizeAnimation({ name: "fade" })]);
    setOpen(first.length);
  };
  const remove = (index: number) => write(first.filter((_, i) => i !== index));

  const nameOptions = (current: string) => {
    const options = [
      ...ANIMATION_PRESETS.filter((preset) => !own.has(preset.id)).map((preset) => ({
        value: preset.id,
        label: preset.label,
      })),
      ...keyframes.map((entry) => ({ value: entry.name, label: `${entry.name} (keyframes)` })),
    ];
    if (!options.some((option) => option.value === current))
      options.push({ value: current, label: `${current} (missing)` });
    return options;
  };

  const drawerNode = (
    <KeyframesDrawer
      open={drawer.open}
      initial={drawer.name}
      onOpenChange={(next) => setDrawer((state) => ({ ...state, open: next }))}
      onUse={
        readOnly
          ? undefined
          : (name) => {
              write([...first, normalizeAnimation({ name, duration: 1000 })]);
              setOpen(first.length);
            }
      }
    />
  );

  if (!first.length && !mixed) return <EmptySection label="Animation" onAdd={add} disabled={readOnly} />;

  return (
    <Section
      title="Animation"
      action={
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="text-xs leading-4 text-text-2 hover:text-text"
            title="Edit the file's shared keyframes as CSS"
            onClick={() => setDrawer({ open: true, name: null })}
          >
            Edit CSS
          </button>
          {drawerNode}
          <IconAction label="Add animation" onClick={add} disabled={readOnly || first.length >= 8}>
            <PlusIcon size={13} />
          </IconAction>
        </div>
      }
    >
      {mixed && (
        <p className="text-[11px] leading-[14px] text-text-fade">
          The layers play different animations. A change gives them all this list.
        </p>
      )}
      {first.map((entry, index) => {
        const expanded = open === index;
        const easing = entry.easing ?? "easeOut";
        const custom = !(EASING_NAMES as string[]).includes(easing);
        const infinite = entry.iterations === "infinite";
        return (
          <div key={`${index}:${entry.name}`} className="flex flex-col gap-1.5">
            <Row>
              <button
                type="button"
                aria-label={expanded ? "Hide timing" : "Show timing"}
                className="flex size-5 shrink-0 items-center justify-center text-text-2 hover:text-text"
                onClick={() => setOpen(expanded ? -1 : index)}
              >
                {expanded ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
              </button>
              <SelectField
                label="Animation"
                className="min-w-0 flex-1"
                value={entry.name}
                options={nameOptions(entry.name)}
                disabled={readOnly}
                onChange={(name) => update(index, { name })}
              />
              {own.has(entry.name) && (
                <button
                  type="button"
                  className="shrink-0 text-xs leading-4 text-text-2 hover:text-text"
                  title={`Edit the keyframes "${entry.name}"`}
                  onClick={() => setDrawer({ open: true, name: entry.name })}
                >
                  Edit
                </button>
              )}
              <IconAction label="Remove animation" onClick={() => remove(index)} disabled={readOnly}>
                <MinusIcon size={13} />
              </IconAction>
            </Row>
            {expanded && (
              <div className="flex flex-col gap-1.5">
                <Row>
                  <NumberField
                    label="T"
                    title="Duration of one run"
                    value={entry.duration}
                    suffix="ms"
                    min={1}
                    step={50}
                    disabled={readOnly}
                    onChange={(duration) => update(index, { duration })}
                  />
                  <NumberField
                    label="D"
                    title="Delay before it starts"
                    value={entry.delay ?? 0}
                    suffix="ms"
                    min={0}
                    step={50}
                    disabled={readOnly}
                    onChange={(delay) => update(index, { delay })}
                  />
                </Row>
                <SelectField
                  label="Easing"
                  value={custom ? CUSTOM : easing}
                  options={EASINGS}
                  disabled={readOnly}
                  onChange={(value) =>
                    update(index, { easing: value === CUSTOM ? "cubic-bezier(0.25, 0.1, 0.25, 1)" : value })
                  }
                />
                {custom && (
                  <EasingField
                    value={easing}
                    disabled={readOnly}
                    onCommit={(value) => update(index, { easing: value })}
                  />
                )}
                <Row>
                  <NumberField
                    label="×"
                    title="How many times it runs"
                    value={entry.iterations === "infinite" ? null : (entry.iterations ?? 1)}
                    placeholder="∞"
                    min={0.1}
                    step={1}
                    disabled={readOnly}
                    onChange={(iterations) => update(index, { iterations })}
                  />
                  <Toggle
                    label="Loop"
                    checked={infinite}
                    disabled={readOnly}
                    onChange={(on) => update(index, { iterations: on ? "infinite" : 1 })}
                  />
                </Row>
                <Row>
                  <SelectField
                    label="Direction"
                    className="min-w-0 flex-1"
                    value={entry.direction ?? "normal"}
                    options={DIRECTIONS}
                    disabled={readOnly}
                    onChange={(direction) => update(index, { direction })}
                  />
                  <SelectField
                    label="Fill mode"
                    className="w-[96px] shrink-0"
                    value={entry.fillMode ?? "both"}
                    options={FILLS}
                    disabled={readOnly}
                    onChange={(fillMode) => update(index, { fillMode })}
                  />
                </Row>
                <Row>
                  <SelectField
                    label="Trigger"
                    className="min-w-0 flex-1"
                    value={entry.trigger ?? "load"}
                    options={TRIGGERS}
                    disabled={readOnly}
                    onChange={(trigger) => update(index, { trigger })}
                  />
                  <PosterField
                    entry={entry}
                    disabled={readOnly}
                    onChange={(posterTime) => update(index, { posterTime })}
                  />
                </Row>
              </div>
            )}
          </div>
        );
      })}
    </Section>
  );
}

/** A custom easing, checked as it is committed: cubic-bezier(), steps(), a CSS keyword or a token. */
function EasingField({
  value,
  disabled,
  onCommit,
}: {
  value: string;
  disabled: boolean;
  onCommit: (value: string) => void;
}) {
  const [problem, setProblem] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <TextField
        value={value}
        disabled={disabled}
        placeholder="cubic-bezier(0.25, 0.1, 0.25, 1)"
        onCommit={(text) => {
          const next = text.trim();
          const ok = isAnimationEasing(next);
          setProblem(!ok);
          if (ok) onCommit(next);
        }}
      />
      {problem && (
        <p className="text-[11px] leading-[14px] text-danger-text">
          Use cubic-bezier(x1, y1, x2, y2) with x from 0 to 1, steps(n) or var(--token).
        </p>
      )}
    </div>
  );
}

/** The moment stills show, in ms: empty is the end state (shown as the placeholder). */
function PosterField({
  entry,
  disabled,
  onChange,
}: {
  entry: Animation;
  disabled: boolean;
  onChange: (posterTime: number | undefined) => void;
}) {
  return (
    <div className="flex w-[124px] shrink-0 items-center gap-0.5">
      <NumberField
        label="P"
        className="min-w-0 flex-1"
        title="Poster: the moment exports and thumbnails show (empty is the end state)"
        value={entry.posterTime ?? null}
        placeholder={`End ${Math.round(animationEnd(entry))}`}
        suffix="ms"
        min={0}
        step={50}
        disabled={disabled}
        onChange={(value) => onChange(value)}
      />
      {entry.posterTime !== undefined && (
        <IconAction label="Show the end state in stills" onClick={() => onChange(undefined)} disabled={disabled}>
          <MinusIcon size={13} />
        </IconAction>
      )}
    </div>
  );
}
