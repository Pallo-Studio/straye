// The render page for nodes on several pages of a file (a combined PDF, a site's shader stills): each page's render
// page (convex/docOps.ts renderHtml, one per page) joined into one HTML document for the renderer.

/** Marks each page's part of a joined render page; renderPdf stacks the parts so pages print in order. */
export const SEGMENT_ATTR = "data-straye-segment";

const WORLD_OPEN = '<div id="world">';
const WORLD_CLOSE = "</div></body></html>";

/**
 * Render pages of several pages (renderRoomHtml's, one per page) as one: the first page's head with the other
 * heads' font links and styles added, and each page's drawing in its own absolutely placed part of the world, so
 * every page keeps its own coordinates. Parts overlap until the printer stacks them (browser.ts stackSegments).
 */
export function joinRenderHtml(pages: string[]): string {
  const [first, ...rest] = pages;
  if (first === undefined) throw new Error("joinRenderHtml needs at least one page.");
  if (!rest.length) return first;
  const split = (html: string) => {
    const headEnd = html.indexOf("</head>");
    const worldStart = html.indexOf(WORLD_OPEN);
    const worldEnd = html.lastIndexOf(WORLD_CLOSE);
    if (headEnd < 0 || worldStart < 0 || worldEnd < worldStart)
      throw new Error("A render page isn't in the form expected.");
    const headStart = html.indexOf("<head>") + "<head>".length;
    return {
      before: html.slice(0, headEnd),
      head: html.slice(headStart, headEnd),
      world: html.slice(worldStart + WORLD_OPEN.length, worldEnd),
    };
  };
  const parts = pages.map(split);
  const base = parts[0] as ReturnType<typeof split>;
  const links = new Set<string>(base.head.match(/<link [^>]*>/g) ?? []);
  const extra: string[] = [];
  for (const part of parts.slice(1)) {
    for (const link of part.head.match(/<link [^>]*>/g) ?? []) {
      if (links.has(link)) continue;
      links.add(link);
      extra.push(link);
    }
    extra.push(...(part.head.match(/<style>[\s\S]*?<\/style>/g) ?? []));
  }
  const worlds = parts
    .map((part, i) => `<div ${SEGMENT_ATTR}="${i}" style="position: absolute; left: 0; top: 0;">${part.world}</div>`)
    .join("");
  return `${base.before}${extra.join("")}</head><body>${WORLD_OPEN}${worlds}${WORLD_CLOSE}`;
}
