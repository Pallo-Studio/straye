// Tool results in a fixed shape agents can rely on: file-scoped tools lead with a header block naming the file
// and a hash of its tokens, then the result as pretty JSON or plain text. Errors are text with isError set.

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export type ToolResult = { content: Content[]; isError?: boolean };

/** A failure the agent should read. Thrown anywhere inside a tool, it becomes an isError result. */
export class ToolError extends Error {}

export const text = (value: string): Content => ({ type: "text", text: value });

/** Objects as 2-space JSON (undefined fields drop out), strings as they are. */
export function data(value: unknown): Content {
  return text(typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

export function fileHeader(file: { id: string; name: string | null }, tokensHash: string): Content {
  return data({ file: { id: file.id, name: file.name }, contentHash: { tokens: tokensHash } });
}

export function errorResult(message: string, header?: Content): ToolResult {
  return { content: [...(header ? [header] : []), text(message)], isError: true };
}

export const nodeNotFound = (id: string) =>
  `Node not found: "${id}". The node may have been deleted, the ID is incorrect, or it exists in a different file. Use get_tree_summary or get_children to discover valid node IDs.`;
