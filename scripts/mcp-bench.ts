// Times a typical agent session against a Straye MCP server: reads, an artboard written into and restyled, its JSX
// read back, and a screenshot. `STRAYE_KEY=... bun scripts/mcp-bench.ts <fileId> [rounds]` (MCP_URL defaults to the
// local deployment's site). Prints each tool's time per round and the median, so runtimes can be compared.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const [fileId = "", roundsText = "3"] = process.argv.slice(2);
const key = process.env.STRAYE_KEY ?? "";
if (!key || !fileId) throw new Error("Set STRAYE_KEY and pass a file id.");
const url = process.env.MCP_URL ?? `${process.env.VITE_CONVEX_SITE_URL ?? "http://127.0.0.1:3211"}/mcp`;
const client = new Client({ name: "mcp-bench", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }),
);

type Result = { content: { type: string; text?: string }[]; isError?: boolean };
const times = new Map<string, number[]>();
async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const started = performance.now();
  const result = (await client.callTool({ name, arguments: args })) as Result;
  const took = performance.now() - started;
  times.set(name, [...(times.get(name) ?? []), took]);
  const text = result.content.map((block) => block.text ?? `[${block.type}]`).join("\n");
  if (result.isError) throw new Error(`${name} failed: ${text.slice(0, 400)}`);
  return text;
}

const rounds = Number(roundsText);
for (let round = 1; round <= rounds; round++) {
  await call("get_basic_info", { fileId });
  const made = await call("create_artboard", {
    fileId,
    name: `Bench ${round}`,
    styles: { width: "480px", height: "320px", backgroundColor: "#F4F7FE" },
  });
  const artboard = /"id": "([a-z0-9]+)"/.exec(made.slice(made.indexOf("}\n{")))?.[1];
  if (!artboard) throw new Error(`No artboard id in: ${made.slice(0, 300)}`);
  await call("write_html", {
    fileId,
    targetNodeId: artboard,
    mode: "insert-children",
    html: '<div style="display:flex;flex-direction:column;gap:8px;padding:24px"><h1 style="font-size:28px;margin:0">Hello</h1><p style="font-size:14px;margin:0;color:#555">From the bench.</p></div>',
  });
  await call("update_styles", { fileId, updates: [{ nodeIds: [artboard], styles: { backgroundColor: "#EAF1FE" } }] });
  await call("get_jsx", { fileId, nodeId: artboard });
  await call("find_nodes", { fileId, textValue: "Hello" });
  await call("get_screenshot", { fileId, nodeId: artboard });
  await call("finish_working_on_nodes", { fileId });
}
await client.close();

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
for (const [name, values] of times)
  console.log(`${name.padEnd(24)} median ${Math.round(median(values))} ms   ${values.map(Math.round).join(", ")}`);
