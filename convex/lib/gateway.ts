import { gatewayUrl } from "./env";

// Convex has no Cloudflare credentials. It reaches the EMAIL and MEDIA bindings through the deployed site Worker's
// /api/internal/* routes at GATEWAY_URL, authenticated with INTERNAL_API_SECRET, which both sides hold.

export type GatewayResult =
  | { kind: "ok"; response: Response }
  | { kind: "retry"; reason: string }
  | { kind: "fatal"; reason: string; status: number }
  | { kind: "misconfigured"; missing: string[]; reason: string };

export type GatewayConfig =
  | { ok: true; base: string; secret: string }
  | { ok: false; missing: string[]; reason: string };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]);

/** Where the Worker lives and the secret it expects, or why Convex can't call it. */
export function gatewayConfig(): GatewayConfig {
  const secret = process.env.INTERNAL_API_SECRET?.trim();
  const base = gatewayUrl();
  const missing = [...(base ? [] : ["GATEWAY_URL"]), ...(secret ? [] : ["INTERNAL_API_SECRET"])];
  if (!base || !secret) return { ok: false, missing, reason: `${missing.join(" and ")} not set.` };

  let host: string;
  try {
    host = new URL(base).hostname;
  } catch {
    return { ok: false, missing: ["GATEWAY_URL"], reason: `GATEWAY_URL ${base} is not a URL.` };
  }
  // Convex runs in the cloud and can't see a dev server on this machine. Say so plainly and leave the work
  // undone, so it can be replayed once GATEWAY_URL points at a deployed Worker.
  if (LOCAL_HOSTS.has(host)) {
    return {
      ok: false,
      missing: ["GATEWAY_URL"],
      reason: `GATEWAY_URL is ${base}, which Convex cloud can't reach. Point it at the deployed Worker.`,
    };
  }
  return { ok: true, base, secret };
}

export async function callGateway(path: string, init: RequestInit = {}): Promise<GatewayResult> {
  const config = gatewayConfig();
  if (!config.ok) return { kind: "misconfigured", missing: config.missing, reason: config.reason };

  let response: Response;
  try {
    response = await fetch(`${config.base}${path}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${config.secret}` },
    });
  } catch (error) {
    return { kind: "retry", reason: `network: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (response.ok) return { kind: "ok", response };
  const reason = `${path} ${response.status}: ${(await response.text()).slice(0, 300)}`;
  // 5xx and 429 are the Worker or a binding having a bad moment; any other 4xx means the request is wrong.
  if (response.status === 429 || response.status >= 500) return { kind: "retry", reason };
  return { kind: "fatal", reason, status: response.status };
}
