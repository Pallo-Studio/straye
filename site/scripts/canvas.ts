// Pulls the landing design's code from the Pallo canvas MCP server (canvas.pallo.studio/mcp) into files.
// PALLO_KEY_FILE=<file holding an access key> bun site/scripts/canvas.ts <tool> '<json args>' [out file]
import { readFileSync, writeFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const key = readFileSync(process.env.PALLO_KEY_FILE ?? "", "utf8").trim();
const client = new Client({ name: "straye-site", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL(process.env.PALLO_MCP ?? "https://canvas.pallo.studio/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  }),
);
const [tool = "", argsJson = "{}", out = ""] = process.argv.slice(2);
const result = (await client.callTool({ name: tool, arguments: JSON.parse(argsJson) })) as {
  content: { type: string; text?: string }[];
  isError?: boolean;
};
const body = result.content.at(-1)?.text ?? "";
if (result.isError) throw new Error(body.slice(0, 500));
if (out) writeFileSync(out, body);
else process.stdout.write(body);
process.stderr.write(`${tool}: ${body.length} chars${out ? ` -> ${out}` : ""}\n`);
await client.close();
