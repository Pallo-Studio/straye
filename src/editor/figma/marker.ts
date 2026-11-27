// What paste checks before loading the Figma decoder (decode.ts), kept apart so the decoder stays out of the editor's
// main bundle.

export const FIGMA_PAYLOAD = /\(figma\)([\s\S]*?)\(\/figma\)/;

/** Whether HTML from the clipboard is a copy made in Figma. */
export function hasFigmaPayload(html: string): boolean {
  return FIGMA_PAYLOAD.test(html);
}

/** Why a Figma copy couldn't be read, worded for a toast. */
export class FigmaPasteError extends Error {}
