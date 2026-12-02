import {
  type Embed,
  embedPosterTime,
  normalizeEmbed,
  RIVE_ALIGNMENTS,
  RIVE_FITS,
  RIVE_POSTER_MS,
  type RiveAlignment,
  type RiveFit,
} from "@straye/doc";
import { useRef } from "react";
import { uploadRive } from "../embeds/place";
import { rivePlayer } from "../embeds/rive-player";
import { useRiveContents } from "../embeds/rive-runtime";
import { MinusIcon } from "../icons";
import type { EditorStore } from "../store";
import { IconAction, NumberField, Row, Section, SelectField, Toggle } from "./controls";
import { useSelection } from "./use-selection";

// Embed (@straye/doc embed.ts): a layer's Rive file. The artboard and state machine it plays, how it fits and
// aligns in the layer, the state machine's inputs as the file has them (number and boolean inputs take a starting
// value; triggers can be fired to try them), and the moment stills show. The canvas plays every change live.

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

/** Fires a trigger input on the layer's embed as the canvas draws it. */
function fire(store: EditorStore, id: string, input: string) {
  const canvas = store.elements.get(id)?.querySelector<HTMLCanvasElement>(":scope > canvas[data-embed-layer]");
  if (canvas) rivePlayer.setInput(canvas, input);
}

export function EmbedSection() {
  const { store, ids, nodes, readOnly } = useSelection();
  const node = nodes.length === 1 ? nodes[0] : undefined;
  const embed = node?.embed;
  const { contents, error } = useRiveContents(embed?.asset);
  const picker = useRef<HTMLInputElement | null>(null);
  if (!node || !embed) return null;

  const write = (patch: Partial<Embed>) => {
    try {
      const next = normalizeEmbed({ ...embed, ...patch });
      store.edit((doc) => doc.setEmbed(ids, next));
    } catch (problem) {
      store.notify?.((problem as Error).message);
    }
  };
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
    <Section
      title="Embed"
      action={
        !readOnly && (
          <IconAction label="Remove embed" onClick={() => store.edit((doc) => doc.setEmbed(ids, null))}>
            <MinusIcon size={13} />
          </IconAction>
        )
      }
    >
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
      {error && <p className="text-xs leading-4 text-danger">{error}</p>}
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
          <span className="px-0.5 text-xs leading-4 text-text-2">Inputs</span>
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
                <span className="min-w-0 flex-1 truncate px-0.5 text-xs leading-4 text-text">{input.name}</span>
                <button
                  type="button"
                  className="h-6 rounded-[6px] bg-tray px-2 text-xs leading-4 text-text hover:bg-hover dark:bg-[#222226]"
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
