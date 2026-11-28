// Smoke test for the local MCP server (packages/cli): runs `straye mcp` over stdio as an MCP client would, lists the
// tools, reads a file, makes an artboard in it and reads it back, then screenshots it (a tool the local server hands
// to the hosted one, since drawing needs the deployment's renderer). The picture is written to /tmp/straye-smoke.jpg.
// `STRAYE_KEY=pk_... bun scripts/local-mcp-smoke.ts <fileId>` (STRAYE_URL defaults to the local backend's site).
import { writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const repo = new URL("..", import.meta.url).pathname;
const fileId = process.argv[2] as string;
const key = process.env.STRAYE_KEY ?? "";
if (!key || !fileId) throw new Error("Set STRAYE_KEY and pass a file id.");
const transport = new StdioClientTransport({
  command: "bun",
  args: [`${repo}/packages/cli/src/index.ts`, "mcp"],
  cwd: repo,
  env: {
    ...process.env,
    STRAYE_KEY: key,
    STRAYE_URL: process.env.STRAYE_URL ?? "http://127.0.0.1:3211",
    STRAYE_APP: "http://localhost:5175",
  } as Record<string, string>,
  stderr: "inherit",
});
const client = new Client({ name: "proof-client", version: "1.0.0" });
await client.connect(transport);
const text = (result: unknown) =>
  ((result as { content: { type: string; text?: string }[] }).content ?? [])
    .map((block) => block.text ?? `[${block.type}]`)
    .join("\n");
const tools = await client.listTools();
console.log(`tools/list: ${tools.tools.length} tools`);
const show = async (name: string, args: Record<string, unknown>) => {
  const started = Date.now();
  const result = await client.callTool({ name, arguments: args });
  console.log(
    `\n### ${name} ${JSON.stringify(args).slice(0, 120)} (${Date.now() - started} ms)${(result as { isError?: boolean }).isError ? " ERROR" : ""}`,
  );
  console.log(text(result).slice(0, 700));
  return text(result);
};
await show("list_files", {});
await show("get_basic_info", { fileId });
const made = await show("create_artboard", {
  fileId,
  name: "Made by straye mcp",
  styles: { width: "400px", height: "300px", backgroundColor: "#EAF1FE" },
});
await show("get_basic_info", { fileId });
const nodeId = /"id": "([a-z0-9]+)"/.exec(made.slice(made.indexOf("}\n{")))?.[1];
if (nodeId) {
  const started = Date.now();
  const shot = (await client.callTool({ name: "get_screenshot", arguments: { fileId, nodeId } })) as {
    isError?: boolean;
    content: { type: string; data?: string; text?: string }[];
  };
  const image = shot.content.find((block) => block.type === "image");
  console.log(
    `\n### get_screenshot {"nodeId":"${nodeId}"} (${Date.now() - started} ms)${shot.isError ? " ERROR" : ""}`,
  );
  if (image?.data) {
    writeFileSync("/tmp/straye-smoke.jpg", Buffer.from(image.data, "base64"));
    console.log(`image, ${Buffer.from(image.data, "base64").byteLength} bytes: /tmp/straye-smoke.jpg`);
  } else console.log(text(shot).slice(0, 300));
}
await client.close();
