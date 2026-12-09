import * as Y from "yjs";
import type { Page } from "./types";

// A page's own settings beside its name and background, kept as strings on its Yjs map: the icon the pages list
// shows, a divider under it in that list, and the layer drawn as the file's cover (the dashboard card).

/** The icons a page can show in the pages list; absent (or unknown) is the plain page. */
export const PAGE_ICONS = ["page", "star", "flag", "bolt", "heart", "check", "archive", "draft"] as const;
export type PageIcon = (typeof PAGE_ICONS)[number];

export const isPageIcon = (value: unknown): value is PageIcon =>
  typeof value === "string" && (PAGE_ICONS as readonly string[]).includes(value);

/** A page as read from its map. The optional fields are only present when set, so older pages read as before. */
export function readPage(map: Y.Map<string>): Page {
  const page: Page = { id: map.get("id") ?? "", name: map.get("name") ?? "", background: map.get("background") ?? "" };
  const icon = map.get("icon");
  if (isPageIcon(icon) && icon !== "page") page.icon = icon;
  if (map.get("divider") === "1") page.divider = true;
  const cover = map.get("cover");
  if (cover) page.cover = cover;
  return page;
}

/** A page's map, for a page written from a snapshot. */
export function pageMap(page: Page): Y.Map<string> {
  const map = new Y.Map<string>();
  map.set("id", page.id);
  map.set("name", page.name);
  map.set("background", page.background);
  if (page.icon && isPageIcon(page.icon) && page.icon !== "page") map.set("icon", page.icon);
  if (page.divider) map.set("divider", "1");
  if (page.cover) map.set("cover", page.cover);
  return map;
}

/**
 * The cover a file's card draws: the page holding a cover layer, with that layer, when the page still has the layer
 * (`has`); else null, and the card shows the first page.
 */
export function coverOf(pages: Page[], has: (pageId: string, nodeId: string) => boolean) {
  for (const page of pages) if (page.cover && has(page.id, page.cover)) return { pageId: page.id, nodeId: page.cover };
  return null;
}
