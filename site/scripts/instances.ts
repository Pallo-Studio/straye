// Prints every component instance on the given pages with the texts inside it (its overrides), so components can
// be rebuilt with props. Exploration only: PALLO_KEY_FILE=<key> bun site/scripts/instances.ts <artboardId>...
import { readFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const FILE = "jd7553mddr6rk1ypf98x69avsn8k06z4";
const key = readFileSync(process.env.PALLO_KEY_FILE ?? "", "utf8").trim();
const client = new Client({ name: "straye-site", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL("https://canvas.pallo.studio/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  }),
);
const last = async (name: string, args: object) =>
  JSON.parse(
    (
      (await client.callTool({ name, arguments: { fileId: FILE, ...args } })) as { content: { text?: string }[] }
    ).content.at(-1)?.text ?? "{}",
  );
type Child = { id: string; name: string; component: string; childCount: number };
async function texts(id: string, out: string[]) {
  for (const c of ((await last("get_children", { nodeId: id })).children ?? []) as Child[]) {
    if (c.component === "Text")
      out.push(
        String(
          (await last("get_node_info", { nodeId: c.id })).textContent ??
            (await last("get_node_info", { nodeId: c.id })).text ??
            "",
        ),
      );
    else if (c.childCount) await texts(c.id, out);
  }
  return out;
}
async function walk(id: string, depth: number) {
  for (const c of ((await last("get_children", { nodeId: id })).children ?? []) as Child[]) {
    if (c.component === "Instance") console.log(`${c.id} ${c.name} :: ${JSON.stringify(await texts(c.id, []))}`);
    else if (c.childCount && depth < 6) await walk(c.id, depth + 1);
  }
}
for (const id of process.argv.slice(2)) {
  console.log(`## ${id}`);
  await walk(id, 0);
}
await client.close();
