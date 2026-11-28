// Makes a file with one big page for canvas performance work: `bun scripts/seed-big-page.ts <access key> [boards] [name]`.
// Each artboard is exactly 100 layers (the artboard itself, a flex header with four texts, three flex rows of five
// cards, each card a frame with an image rectangle, two texts and a button with its label, and one absolutely placed
// rectangle named "Drag me"), so the default 50 boards make a 5,000-layer page. Boards sit in a grid ten across.
// Talks to the MCP server (MCP_URL, default <VITE_CONVEX_SITE_URL>/mcp from .env.local) with an access key from
// Team settings, Agents. Prints the file's URL and id, and the first board's "Drag me" layer for drag tests.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const [key = "", boardsArg = "50", name = "5k layers"] = process.argv.slice(2);
if (!key) {
  console.error("Usage: bun scripts/seed-big-page.ts <access key> [boards] [name]");
  process.exit(1);
}
const boards = Number(boardsArg);
const url = process.env.MCP_URL ?? `${process.env.VITE_CONVEX_SITE_URL ?? "http://127.0.0.1:3211"}/mcp`;
const client = new Client({ name: "seed-big-page", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }),
);

async function call<T>(tool: string, args: Record<string, unknown>): Promise<T> {
  const result = (await client.callTool({ name: tool, arguments: args })) as {
    content: { type: string; text?: string }[];
    isError?: boolean;
  };
  const texts = result.content.filter((block) => block.type === "text").map((block) => block.text ?? "");
  if (result.isError) throw new Error(`${tool}: ${texts.join("\n")}`);
  // A result can lead with blocks about the file (its name, content hashes); the answer is the last one.
  const text = texts[texts.length - 1] ?? "";
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}

const WIDTH = 1440;
const HEIGHT = 900;
const GAP = 160;
const ACROSS = 10;
const COLORS = ["#F2366B", "#3B82F6", "#10B981", "#F59E0B", "#8B5CF6", "#06B6D4"];

function card(board: number, row: number, col: number): string {
  const color = COLORS[(board + row + col) % COLORS.length];
  return `<div layer-name="Card ${row * 5 + col + 1}" style="display:flex;flex-direction:column;gap:12px;padding:16px;width:240px;background:#ffffff;border-radius:12px;border:1px solid #e5e5e5">
  <div layer-name="Image" style="width:208px;height:96px;border-radius:8px;background:${color}"></div>
  <p style="font-size:16px;font-weight:600;color:#111111">Card ${row * 5 + col + 1} on board ${board + 1}</p>
  <p style="font-size:13px;line-height:18px;color:#666666">A short description that wraps over a couple of lines.</p>
  <div layer-name="Button" style="display:flex;padding:8px 12px;border-radius:6px;background:#111111"><p style="font-size:12px;color:#ffffff">Open</p></div>
</div>`;
}

function boardHtml(board: number): string {
  const header = `<div layer-name="Header" style="display:flex;flex-direction:row;gap:24px;align-items:center">
  <p style="font-size:24px;font-weight:700;color:#111111">Board ${board + 1}</p>
  <p style="font-size:14px;color:#666666">Overview</p>
  <p style="font-size:14px;color:#666666">Reports</p>
  <p style="font-size:14px;color:#666666">Settings</p>
</div>`;
  const rows = [0, 1, 2]
    .map(
      (row) =>
        `<div layer-name="Row ${row + 1}" style="display:flex;flex-direction:row;gap:24px">${[0, 1, 2, 3, 4]
          .map((col) => card(board, row, col))
          .join("")}</div>`,
    )
    .join("");
  const drag = `<div layer-name="Drag me" style="position:absolute;left:1180px;top:40px;width:200px;height:120px;border-radius:16px;background:#F2366B"></div>`;
  return header + rows + drag;
}

const file = await call<{ fileId: string; url: string }>("create_file", { name });
console.log("file", file.fileId, file.url);
let firstDrag: string | null = null;
const started = Date.now();
for (let board = 0; board < boards; board++) {
  const art = await call<{ id: string }>("create_artboard", {
    fileId: file.fileId,
    name: `Board ${board + 1}`,
    styles: {
      width: `${WIDTH}px`,
      height: `${HEIGHT}px`,
      display: "flex",
      flexDirection: "column",
      gap: "32px",
      padding: "40px",
      backgroundColor: "#f5f5f5",
    },
  });
  // create_artboard finds a free spot; the grid is set after.
  await call<unknown>("update_styles", {
    fileId: file.fileId,
    updates: [
      {
        nodeIds: [art.id],
        styles: {
          left: `${(board % ACROSS) * (WIDTH + GAP)}px`,
          top: `${Math.floor(board / ACROSS) * (HEIGHT + GAP)}px`,
        },
      },
    ],
  });
  const written = await call<unknown>("write_html", {
    fileId: file.fileId,
    targetNodeId: art.id,
    mode: "insert-children",
    html: boardHtml(board),
  });
  if (board === 0) {
    const match = /"id":\s*"([^"]+)"[^}]*"name":\s*"Drag me"|"Drag me"[^}]*"id":\s*"([^"]+)"/.exec(
      JSON.stringify(written),
    );
    firstDrag = match?.[1] ?? match?.[2] ?? null;
  }
  if ((board + 1) % 10 === 0)
    console.log(`board ${board + 1}/${boards} (${Math.round((Date.now() - started) / 1000)}s)`);
}
const info = await call<unknown>("get_basic_info", { fileId: file.fileId });
const count = /"nodeCount":\s*(\d+)/.exec(JSON.stringify(info))?.[1];
console.log(JSON.stringify({ fileId: file.fileId, url: file.url, layers: count ? Number(count) : null, firstDrag }));
await client.close();
