// A minimal PDF writer: one page per picture, each page the node's size, the picture a JPEG drawn edge to edge.
// Used when the browser can't print (Chromium's printToPDF never answers under the local Browser Rendering
// emulator), so PDF exports still work, as images instead of vector pages.

export type PdfPage = { jpeg: Uint8Array; pixelWidth: number; pixelHeight: number; width: number; height: number };

const encoder = new TextEncoder();

/** CSS pixels to PDF points, as Chromium prints them (96 px to 72 pt). */
const PT = 0.75;

export function imagePdf(pages: PdfPage[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: Uint8Array | string) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, body: () => void) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    body();
    push("\nendobj\n");
  };

  push("%PDF-1.4\n%âãÏÓ\n");
  // Objects: 1 catalog, 2 page tree, then three per page: page, content stream, image.
  const pageIds = pages.map((_, i) => 3 + i * 3);
  object(1, () => push("<< /Type /Catalog /Pages 2 0 R >>"));
  object(2, () =>
    push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`),
  );
  pages.forEach((page, i) => {
    const pageId = 3 + i * 3;
    const w = +(page.width * PT).toFixed(2);
    const h = +(page.height * PT).toFixed(2);
    const draw = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    object(pageId, () =>
      push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${pageId + 2} 0 R >> >> /Contents ${pageId + 1} 0 R >>`,
      ),
    );
    object(pageId + 1, () => push(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
    object(pageId + 2, () => {
      push(
        `<< /Type /XObject /Subtype /Image /Width ${page.pixelWidth} /Height ${page.pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
      );
      push(page.jpeg);
      push("\nendstream");
    });
  });
  const count = 3 + pages.length * 3;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) push(`${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

type Rect = { x: number; y: number; width: number; height: number };

export type PrintSheet = { nodeId: string; pageRule: string; sheetStyle: string; copyStyle: string };

/**
 * The CSS for each printed page: an @page of the node's size, a sheet that size holding a copy of the drawing, and
 * the copy's shift that puts the node at the sheet's top left. The sheet is strictly contained: overflow: hidden alone
 * only clips the copy's other artboards, and Chromium still widened the printed layout to reach them, shrinking every
 * page of a combined PDF of side by side artboards to fit.
 */
export function printSheets(pages: { id: string; rect: Rect }[]): PrintSheet[] {
  return pages.map(({ id, rect }, i) => ({
    nodeId: id,
    pageRule: `@page p${i} { size: ${rect.width}px ${rect.height}px; margin: 0; }`,
    sheetStyle: `page: p${i}; position: relative; overflow: hidden; contain: strict; width: ${rect.width}px; height: ${rect.height}px; break-after: page;`,
    copyStyle: `position: absolute; left: ${-rect.x}px; top: ${-rect.y}px;`,
  }));
}

/**
 * Runs in the render page before printing: replaces the drawing with one sheet per page, each holding a copy of only
 * the artboard its node is in (or the whole drawing, if the node isn't found). Self-contained, as page.evaluate needs.
 */
export function layOutPrintSheets(sheets: PrintSheet[]): void {
  const world = document.getElementById("world");
  if (!world) return;
  const style = document.createElement("style");
  style.textContent = sheets.map((sheet) => sheet.pageRule).join("\n");
  document.head.appendChild(style);
  const holder = document.createElement("div");
  for (const entry of sheets) {
    const sheet = document.createElement("div");
    sheet.style.cssText = entry.sheetStyle;
    let top: Element | null = world.querySelector(`[data-node-id="${CSS.escape(entry.nodeId)}"]`);
    while (top && top.parentElement !== world) top = top.parentElement;
    const copy = (top ? world.cloneNode(false) : world.cloneNode(true)) as HTMLElement;
    if (top) copy.appendChild(top.cloneNode(true));
    copy.removeAttribute("id");
    // The render page styles `.world` like `#world`: tokens, base type and colour.
    copy.className = "world";
    copy.style.cssText = entry.copyStyle;
    sheet.appendChild(copy);
    holder.appendChild(sheet);
  }
  world.replaceWith(holder);
}
