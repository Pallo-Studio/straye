import {
  type Embed,
  embedPosterTime,
  normalizeEmbed,
  RIVE_ALIGNMENTS,
  RIVE_FITS,
  RIVE_POSTER_MS,
  type RiveAlignment,
  type RiveEmbed,
  type RiveFit,
  SPLINE_POSTER_MS,
  type SplineEmbed,
  type SplineVariableValue,
} from "@straye/doc";
import { useRef, useState } from "react";
import { uploadRive } from "../embeds/place";
import { rivePlayer } from "../embeds/rive-player";
import { useRiveContents } from "../embeds/rive-runtime";
import { splinePlayer, useSplineContents } from "../embeds/spline-player";
import { MinusIcon } from "../icons";
import type { EditorStore } from "../store";
import { IconAction, NumberField, Row, Section, SelectField, TextField, Toggle } from "./controls";
import { useSelection } from "./use-selection";

// Embed (@straye/doc embed.ts): a layer's Rive file or Spline scene. The canvas plays every change live.
//   - Rive: the artboard and state machine it plays, how it fits and aligns in the layer, the state machine's inputs
//     as the file has them (number and boolean inputs take a starting value; triggers can be fired to try them).
//   - Spline: where the scene came from (and a refresh from Spline), its variables as the scene has them, each
//     taking a starting value, the events it defines (each can be emitted to try it), and the camera zoom.
// Both take the moment stills show.

const FIT_LABELS: Record<RiveFit, string> = {
  contain: "Contain",
  cover: "Cover",
  fill: "Fill",
  fitWidth: "Fit width",
  fitHeight: "Fit height",
  none: "None",
  scaleDown: "Scale down",
  layout: "Layout",
};

const ALIGNMENT_LABELS: Record<RiveAlignment, string> = {
  center: "Center",
  topLeft: "Top left",
  topCenter: "Top center",
  topRight: "Top right",
  centerLeft: "Center left",
  centerRight: "Center right",
  bottomLeft: "Bottom left",
  bottomCenter: "Bottom center",
  bottomRight: "Bottom right",
};

const FIRST = "";

/** Fire and Emit: text actions like Replace and Reset, so a list of inputs reads as one list. */
const TRY_BUTTON = "h-6 shrink-0 rounded-[6px] px-2 text-xs leading-4 text-text-2 hover:bg-hover hover:text-text";

/** Fires a trigger input on the layer's embed as the canvas draws it. */
function fire(store: EditorStore, id: string, input: string) {
  const canvas = store.elements.get(id)?.querySelector<HTMLCanvasElement>(":scope > canvas[data-embed-layer]");
  if (canvas) rivePlayer.setInput(canvas, input);
}

type SectionProps = { store: EditorStore; ids: string[]; readOnly: boolean };

/** Writes a change to the embed on every selected layer, checked first (a bad value says why, not throws). */
function writer<T extends Embed>(store: EditorStore, ids: string[], embed: T) {
  return (patch: Partial<T>) => {
    try {
      const next = normalizeEmbed({ ...embed, ...patch });
      store.edit((doc) => doc.setEmbed(ids, next));
    } catch (problem) {
      store.notify?.((problem as Error).message);
    }
  };
}

/** What went wrong, in plain words and what to do; the runtime's own message is kept for its tooltip. */
function EmbedProblem({ detail, children }: { detail: string; children: string }) {
  return (
    <p className="text-[11px] leading-[14px] text-danger-text" title={detail}>
      {children}
    </p>
  );
}

function RemoveEmbed({ store, ids, readOnly }: SectionProps) {
  if (readOnly) return null;
  return (
    <IconAction label="Remove embed" onClick={() => store.edit((doc) => doc.setEmbed(ids, null))}>
      <MinusIcon size={13} />
    </IconAction>
  );
}

export function EmbedSection() {
  const { store, ids, nodes, readOnly } = useSelection();
  const node = nodes.length === 1 ? nodes[0] : undefined;
  const embed = node?.embed;
  if (!node || !embed) return null;
  if (embed.kind === "spline") return <SplineSection store={store} ids={ids} readOnly={readOnly} embed={embed} />;
  return <RiveSection store={store} ids={ids} readOnly={readOnly} embed={embed} />;
}

function RiveSection({ store, ids, readOnly, embed }: SectionProps & { embed: RiveEmbed }) {
  const { contents, error } = useRiveContents(embed.asset);
  const picker = useRef<HTMLInputElement | null>(null);
  const write = writer(store, ids, embed);
  const artboard = embed.artboard
    ? contents?.artboards.find((entry) => entry.name === embed.artboard)
    : contents?.artboards[0];
  const machine = embed.animation
    ? undefined
    : embed.stateMachine
      ? artboard?.stateMachines.find((entry) => entry.name === embed.stateMachine)
      : artboard?.stateMachines[0];
  const plays = embed.stateMachine ? `sm:${embed.stateMachine}` : embed.animation ? `an:${embed.animation}` : FIRST;
  const playOptions = [
    { value: FIRST, label: "First state machine" },
    ...(artboard?.stateMachines ?? []).map((entry) => ({ value: `sm:${entry.name}`, label: entry.name })),
    ...(artboard?.animations ?? []).map((name) => ({ value: `an:${name}`, label: `${name} (animation)` })),
  ];
  const setInput = (name: string, value: number | boolean | undefined) => {
    const inputs = { ...embed.inputs };
    if (value === undefined) delete inputs[name];
    else inputs[name] = value;
    write({ inputs });
  };

  return (
    <Section title="Embed" action={<RemoveEmbed store={store} ids={ids} readOnly={readOnly} />}>
      <Row>
        <span className="min-w-0 flex-1 truncate text-xs leading-4 text-text" title={embed.asset}>
          {embed.name ?? "Rive file"}
        </span>
        {!readOnly && (
          <button
            type="button"
            className="h-6 rounded-[6px] px-2 text-xs leading-4 text-text-2 hover:bg-hover hover:text-text"
            onClick={() => picker.current?.click()}
          >
            Replace
          </button>
        )}
        <input
          ref={picker}
          type="file"
          accept=".riv"
          className="hidden"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!file) return;
            void uploadRive(store, file)
              .then((placed) =>
                write({
                  asset: placed.asset,
                  name: placed.name,
                  width: placed.width,
                  height: placed.height,
                  artboard: undefined,
                  stateMachine: undefined,
                  animation: undefined,
                  inputs: undefined,
                }),
              )
              .catch((problem: unknown) => store.onError?.(problem));
          }}
        />
      </Row>
      {error && (
        <EmbedProblem detail={error}>
          This Rive file didn't load. Replace it with a fresh export from Rive.
        </EmbedProblem>
      )}
      <SelectField
        label="Artboard"
        value={embed.artboard ?? FIRST}
        options={[
          { value: FIRST, label: contents?.artboards[0] ? `${contents.artboards[0].name} (first)` : "First" },
          ...(contents?.artboards ?? []).map((entry) => ({ value: entry.name, label: entry.name })),
        ]}
        disabled={readOnly || !contents}
        onChange={(value) =>
          write({ artboard: value || undefined, stateMachine: undefined, animation: undefined, inputs: undefined })
        }
      />
      <SelectField
        label="Plays"
        value={plays}
        options={playOptions}
        disabled={readOnly || !contents}
        onChange={(value) =>
          write({
            stateMachine: value.startsWith("sm:") ? value.slice(3) : undefined,
            animation: value.startsWith("an:") ? value.slice(3) : undefined,
            inputs: undefined,
          })
        }
      />
      <Row>
        <SelectField
          label="Fit"
          className="flex-1"
          value={embed.fit}
          options={RIVE_FITS.map((value) => ({ value, label: FIT_LABELS[value] }))}
          disabled={readOnly}
          onChange={(fit) => write({ fit })}
        />
        <SelectField
          label="Align"
          className="flex-1"
          value={embed.alignment}
          options={RIVE_ALIGNMENTS.map((value) => ({ value, label: ALIGNMENT_LABELS[value] }))}
          disabled={readOnly}
          onChange={(alignment) => write({ alignment })}
        />
      </Row>
      {machine && machine.inputs.length > 0 && (
        <div className="flex flex-col gap-1.5" data-embed-inputs="">
          <span className="text-xs leading-4 text-text-2">Inputs</span>
          {machine.inputs.map((input) => {
            const own = embed.inputs?.[input.name];
            if (input.type === "number")
              return (
                <NumberField
                  key={input.name}
                  label={input.name}
                  value={typeof own === "number" ? own : (input.value as number)}
                  disabled={readOnly}
                  onChange={(value) => setInput(input.name, value)}
                />
              );
            if (input.type === "boolean")
              return (
                <Toggle
                  key={input.name}
                  label={input.name}
                  checked={typeof own === "boolean" ? own : !!input.value}
                  disabled={readOnly}
                  onChange={(value) => setInput(input.name, value)}
                />
              );
            return (
              <Row key={input.name}>
                <span className="min-w-0 flex-1 truncate text-xs leading-4 text-text-2">{input.name}</span>
                <button
                  type="button"
                  className={TRY_BUTTON}
                  onClick={() => {
                    for (const id of ids) fire(store, id, input.name);
                  }}
                >
                  Fire
                </button>
              </Row>
            );
          })}
        </div>
      )}
      <NumberField
        label="Poster"
        suffix="ms"
        min={0}
        step={100}
        value={embed.posterTime ?? null}
        placeholder={String(RIVE_POSTER_MS)}
        title={`Stills and thumbnails show the frame at ${embedPosterTime(embed)} ms`}
        disabled={readOnly}
        onChange={(posterTime) => write({ posterTime })}
      />
    </Section>
  );
}

/** The layer box the selected layer's Spline scene draws in, for trying its events. */
function splineBox(store: EditorStore, id: string): HTMLElement | null {
  return store.elements.get(id)?.querySelector<HTMLElement>(":scope > div[data-embed-layer]") ?? null;
}

function SplineSection({ store, ids, readOnly, embed }: SectionProps & { embed: SplineEmbed }) {
  const { contents, error } = useSplineContents(embed.scene);
  const [refreshing, setRefreshing] = useState(false);
  const write = writer(store, ids, embed);
  const setVariable = (name: string, value: SplineVariableValue | undefined) => {
    const variables = { ...embed.variables };
    if (value === undefined) delete variables[name];
    else variables[name] = value;
    write({ variables });
  };
  const refresh = () => {
    const keep = store.room?.keepSplineScene;
    if (!embed.sourceUrl || !keep) return;
    setRefreshing(true);
    keep(embed.sourceUrl)
      .then((kept) => {
        write({ scene: kept.url, sourceUrl: kept.sourceUrl });
        store.notify?.("Refreshed from Spline");
      })
      .catch((problem: unknown) => store.onError?.(problem))
      .finally(() => setRefreshing(false));
  };
  const variables = Object.entries(contents?.variables ?? {});

  return (
    <Section title="Embed" action={<RemoveEmbed store={store} ids={ids} readOnly={readOnly} />}>
      <Row>
        <span
          className="min-w-0 flex-1 truncate text-xs leading-4 text-text"
          title={embed.sourceUrl ?? embed.scene}
          data-spline-source=""
        >
          {embed.name ?? "Spline scene"}
        </span>
        {!readOnly && embed.sourceUrl && (
          <button
            type="button"
            className="h-6 rounded-[6px] px-2 text-xs leading-4 text-text-2 hover:bg-hover hover:text-text disabled:opacity-60"
            disabled={refreshing}
            title={`Fetch ${embed.sourceUrl} again, for changes published in Spline`}
            onClick={refresh}
          >
            {refreshing ? "Refreshing" : "Refresh from Spline"}
          </button>
        )}
      </Row>
      {error && (
        <EmbedProblem detail={error}>
          {embed.sourceUrl
            ? "This scene didn't load. Refresh it from Spline, or paste its code export URL again."
            : "This scene didn't load. Paste its code export URL again."}
        </EmbedProblem>
      )}
      {!contents && !error && (
        <p className="text-[11px] leading-[14px] text-text-fade">Reading the scene's variables and events</p>
      )}
      {contents && !variables.length && !contents.events.length && (
        <p className="text-[11px] leading-[14px] text-text-fade">This scene has no variables or events.</p>
      )}
      {variables.length > 0 && (
        <div className="flex flex-col gap-1.5" data-embed-variables="">
          <span className="text-xs leading-4 text-text-2">Variables</span>
          {variables.map(([name, initial]) => {
            const own = embed.variables?.[name];
            if (typeof initial === "number")
              return (
                <NumberField
                  key={name}
                  label={name}
                  value={typeof own === "number" ? own : initial}
                  step={0.1}
                  disabled={readOnly}
                  onChange={(value) => setVariable(name, value)}
                />
              );
            if (typeof initial === "boolean")
              return (
                <Toggle
                  key={name}
                  label={name}
                  checked={typeof own === "boolean" ? own : initial}
                  disabled={readOnly}
                  onChange={(value) => setVariable(name, value)}
                />
              );
            return (
              <TextField
                key={name}
                label={name}
                mono={false}
                value={typeof own === "string" ? own : String(initial)}
                disabled={readOnly}
                onCommit={(value) => setVariable(name, value)}
              />
            );
          })}
        </div>
      )}
      {contents && contents.events.length > 0 && (
        <div className="flex flex-col gap-1.5" data-embed-events="">
          <span className="text-xs leading-4 text-text-2">Events</span>
          {contents.events.flatMap((event) =>
            event.objects.map((object) => (
              <Row key={`${event.name}:${object.id}`}>
                <span className="min-w-0 flex-1 truncate text-xs leading-4 text-text-2">
                  {event.name} on {object.name}
                </span>
                <button
                  type="button"
                  className={TRY_BUTTON}
                  title={`Emit ${event.name} on ${object.name}, as a prototype's Set embed input does`}
                  onClick={() => {
                    for (const id of ids) {
                      const box = splineBox(store, id);
                      if (box) splinePlayer.setInput(box, `${event.name}:${object.name}`);
                    }
                  }}
                >
                  Emit
                </button>
              </Row>
            )),
          )}
        </div>
      )}
      <Row>
        <NumberField
          label="Zoom"
          className="flex-1"
          min={0.05}
          max={20}
          step={0.1}
          value={embed.zoom ?? null}
          placeholder="1"
          disabled={readOnly}
          onChange={(zoom) => write({ zoom })}
        />
        <NumberField
          label="Poster"
          className="flex-1"
          suffix="ms"
          min={0}
          step={100}
          value={embed.posterTime ?? null}
          placeholder={String(SPLINE_POSTER_MS)}
          title={`Stills and thumbnails show the scene ${embedPosterTime(embed)} ms after it loads`}
          disabled={readOnly}
          onChange={(posterTime) => write({ posterTime })}
        />
      </Row>
    </Section>
  );
}
