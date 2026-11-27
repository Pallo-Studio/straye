import { getShaderNoiseTexture } from "@paper-design/shaders";
import { type MetadataFramework, toHtml, toHtmlDocument, withFrameMetadata } from "@straye/doc";
import { pageShadersScript } from "~/lib/shader-runtime";
import type { EditorStore } from "../store";

// What copying a page carries of its SEO: Copy as HTML on a page (a top-level frame) is a whole document with its
// head, and Copy as React or Tailwind can carry the head as a Next.js metadata export or a TanStack Start head
// option, picked in the Export section and remembered in this browser.

export type CopyMetadata = "none" | MetadataFramework;

const KEY = "straye-copy-metadata";

export function copyMetadata(): CopyMetadata {
  try {
    const value = localStorage.getItem(KEY);
    return value === "next" || value === "tanstack" ? value : "none";
  } catch {
    return "none";
  }
}

export function setCopyMetadata(value: CopyMetadata) {
  try {
    localStorage.setItem(KEY, value);
  } catch {
    // Private windows can refuse storage; the choice then lasts until the page reloads, in the component's state.
  }
}

/** The one page selected, when the selection is exactly one top-level frame. */
export function selectedPage(store: EditorStore, ids: string[]): string | null {
  return ids.length === 1 && store.doc.isArtboard(ids[0] as string) ? (ids[0] as string) : null;
}

/** React code with the page's head as the chosen framework wants it, when one page is selected. */
export function withPageHead(store: EditorStore, ids: string[], code: string, choice = copyMetadata()): string {
  const page = selectedPage(store, ids);
  return page && choice !== "none" ? withFrameMetadata(store.doc, page, code, choice) : code;
}

/** HTML for the selection: a whole document for one page, its shader fills drawn by their script, else the layers. */
export function pageOrLayersHtml(store: EditorStore, ids: string[]): string {
  const page = selectedPage(store, ids);
  if (!page) return toHtml(store.doc, ids);
  return toHtmlDocument(store.doc, page, { shaderScript: pageShadersScript(getShaderNoiseTexture()?.src ?? "") });
}
