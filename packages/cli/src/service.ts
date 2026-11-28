// The Straye service the local MCP server talks to: <STRAYE_URL>/mcp/local for its data and docs
// (convex/lib/mcpLocalHttp.ts), and <STRAYE_URL>/mcp for the tools that only the cloud can run (screenshots and
// exports need its renderer). Every request carries the access key; the service checks it each time.

export class ServiceRefused extends Error {}

export type Service = {
  /** The Convex site URL, e.g. https://api.straye.dev. */
  url: string;
  key: string;
  request<T>(body: Record<string, unknown>): Promise<T>;
};

export function service(url: string, key: string): Service {
  const base = url.replace(/\/+$/, "");
  return {
    url: base,
    key,
    async request<T>(body: Record<string, unknown>): Promise<T> {
      const response = await fetch(`${base}/mcp/local`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = (await response.json().catch(() => null)) as { ok?: boolean; result?: T; error?: string } | null;
      if (response.status === 401) throw new ServiceRefused(answer?.error ?? "That access key isn't valid.");
      if (!answer?.ok) throw new Error(answer?.error ?? `Straye answered ${response.status}.`);
      return answer.result as T;
    },
  };
}

export const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
export const fromBase64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"));
