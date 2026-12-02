import { embedLayerStyle, embedPosterTime, type NodeData } from "@straye/doc";
import { type CSSProperties, createContext, useContext, useEffect, useRef } from "react";
import { rivePlayer } from "./rive-player";

// A node's Rive embed on the canvas (@straye/doc embed.ts): a <canvas data-embed-layer> at the back of the node
// (z-index -1 in its isolated stacking context, like a video fill), played by the shared player (rive-player.ts) on
// the motion clock. On the canvas it takes no pointer: clicks select the layer. In present mode it does, so a state
// machine's hover and click listeners work as on the site.

/** True inside the prototype player, where embeds take the pointer. */
export const EmbedPointers = createContext(false);

export function RiveLayer({ node }: { node: NodeData }) {
  const embed = node.embed?.kind === "rive" ? node.embed : undefined;
  const ref = useRef<HTMLCanvasElement | null>(null);
  const handle = useRef<ReturnType<typeof rivePlayer.mount> | null>(null);
  const interactive = useContext(EmbedPointers);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const mounted = rivePlayer.mount(canvas, node.id);
    handle.current = mounted;
    return () => {
      mounted.dispose();
      handle.current = null;
    };
  }, [node.id]);

  useEffect(() => {
    handle.current?.update(embed ?? null);
  }, [embed]);

  // Present mode: the pointer goes to the state machine's listeners too (the prototype's own triggers still run).
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !interactive) return;
    const on = (kind: "down" | "move" | "up" | "exit") => (event: PointerEvent) =>
      rivePlayer.pointer(canvas, kind, event.clientX, event.clientY);
    const handlers = [
      ["pointerdown", on("down")],
      ["pointermove", on("move")],
      ["pointerup", on("up")],
      ["pointerleave", on("exit")],
    ] as const;
    for (const [type, handler] of handlers) canvas.addEventListener(type, handler);
    return () => {
      for (const [type, handler] of handlers) canvas.removeEventListener(type, handler);
    };
  }, [interactive]);

  if (!embed) return null;
  const style = embedLayerStyle() as CSSProperties;
  if (interactive) style.pointerEvents = "auto";
  return (
    <canvas
      ref={ref}
      data-embed-layer=""
      data-embed-kind={embed.kind}
      data-poster-time={String(embedPosterTime(embed))}
      aria-hidden
      style={style}
    />
  );
}
