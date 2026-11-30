// Exports every page of the Straye · Landing canvas file (each artboard as JSX with inline styles) into
// site/export/, with an index of what was exported. PALLO_KEY_FILE=<key file> bun site/scripts/export.ts
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const FILE = "jd7553mddr6rk1ypf98x69avsn8k06z4";
const PAGES: Record<string, string> = {
  eqcy1icseyrb: "components",
  k00hy360yqke: "home",
  rbh8t31qzzra: "pricing",
  fp1svdkxuqj0: "self-host",
  "87x0ya26iatn": "contact",
  icb4qvj249tk: "privacy",
  rb0xit5tu27r: "terms",
  hl38yeehmy02: "licence",
  "1qa5r1pwpa0i": "changelog",
  "07wb9n4i0trp": "docs",
  ptii9e6nndnc: "auth-404",
};
const key = readFileSync(process.env.PALLO_KEY_FILE ?? "", "utf8").trim();
const client = new Client({ name: "straye-site", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL("https://canvas.pallo.studio/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  }),
);
async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const result = (await client.callTool({ name, arguments: args })) as {
    content: { type: string; text?: string }[];
    isError?: boolean;
  };
  const blocks = result.content.map((block) => block.text ?? "");
  if (result.isError) throw new Error(`${name}: ${blocks.join(" ").slice(0, 300)}`);
  // The first block is the file the call acted on; the answer is the last one.
  return blocks.at(-1) ?? "";
}
const lastJson = (text: string) => JSON.parse(text);

const dir = new URL("../export/", import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
const index: { page: string; pageId: string; id: string; name: string; width: number; file: string; bytes: number }[] =
  [];
for (const [pageId, page] of Object.entries(PAGES)) {
  const info = lastJson(await call("get_basic_info", { fileId: FILE, pageId }));
  for (const board of info.artboards as { id: string; name: string; width: number }[]) {
    const slug = board.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const file = `${page}--${slug}.jsx.txt`;
    const jsx = await call("get_jsx", { fileId: FILE, nodeId: board.id, format: "inline-styles" });
    const code = jsx.trimStart();
    writeFileSync(dir + file, code);
    index.push({ page, pageId, id: board.id, name: board.name, width: board.width, file, bytes: code.length });
    process.stderr.write(`${page} / ${board.name}: ${code.length} chars\n`);
  }
}
writeFileSync(dir + "index.json", JSON.stringify(index, null, 2));
await client.close();
