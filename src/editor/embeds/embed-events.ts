// The DOM event an embed layer sends for each event its scene reports (a Rive state machine's event, a Spline
// scene's mouseDown on an object), bubbling from the layer, which the prototype player turns into embedEvent
// triggers on the layer holding the embed.

export const EMBED_EVENT = "straye:embed-event";
export type EmbedEventDetail = { nodeId: string; name: string; properties: Record<string, unknown> };
