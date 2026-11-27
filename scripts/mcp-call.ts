// A real MCP client against a Straye server (MCP_URL, default <VITE_CONVEX_SITE_URL>/mcp): `bun mcp-call.ts <key> '<json [[tool,args],...]>' [outdir]`.
// Prints each result's text (trimmed) and saves images to outdir.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const [key = "", callsJson = "[]", outDir = process.cwd()] = process.argv.slice(2);
// The MCP server is on the Convex site; bun reads VITE_CONVEX_SITE_URL from .env.local.
const url = process.env.MCP_URL ?? `${process.env.VITE_CONVEX_SITE_URL ?? "http://127.0.0.1:3211"}/mcp`;
const client = new Client({ name: process.env.MCP_CLIENT ?? "mcp-call", version: "1.0.0" });
const transport = new StreamableHTTPClientTransport(new URL(url), {
  requestInit: { headers: { Authorization: `Bearer ${key}` } },
});
await client.connect(transport);
// "@path" reads the calls from a JSON file, which saves shell quoting.
const calls = JSON.parse(callsJson.startsWith("@") ? readFileSync(callsJson.slice(1), "utf8") : callsJson) as [
  string,
  Record<string, unknown>,
][];
const max = Number(process.env.MAX ?? 1500);
let n = 0;
for (const [name, args] of calls) {
  const started = Date.now();
  if (name === "__list") {
    const tools = await client.listTools();
    console.log(`### tools/list (${tools.tools.length})\n${tools.tools.map((t) => t.name).join(", ")}`);
    continue;
  }
  const result = (await client.callTool({ name, arguments: args })) as {
    content: { type: string; text?: string; data?: string; mimeType?: string }[];
    isError?: boolean;
  };
  console.log(
    `\n### ${name} ${JSON.stringify(args).slice(0, 200)}${result.isError ? " (isError)" : ""} ${Date.now() - started}ms`,
  );
  for (const block of result.content) {
    if (block.type === "text") console.log((block.text ?? "").slice(0, max));
    else if (block.type === "image" && block.data) {
      const file = join(outDir, `shot-${Date.now()}-${n++}.${block.mimeType === "image/png" ? "png" : "jpg"}`);
      writeFileSync(file, Buffer.from(block.data, "base64"));
      console.log(`[image ${block.mimeType} saved ${file}]`);
    }
  }
}
await client.close();
