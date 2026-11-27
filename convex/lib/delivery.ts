import type { GatewayEmail } from "./emailContract";
import { isLocalSite } from "./env";
import { callGateway } from "./gateway";

/**
 * The result of one delivery attempt. Only `retry` is worth trying again: a 4xx means the request itself is
 * wrong, and missing configuration will not fix itself between attempts.
 */
export type Outcome =
  | { kind: "sent"; messageId?: string }
  | { kind: "retry"; reason: string }
  | { kind: "fatal"; reason: string }
  | { kind: "misconfigured"; missing: string[]; reason?: string };

export type EmailMessage = Omit<GatewayEmail, "from">;

export const SENDER = { email: "hello@straye.dev", name: "Straye" } as const;

// Sent by the app Worker's EMAIL binding, reached through /api/internal/email. No Cloudflare API token exists
// anywhere: the binding authorises the Worker, and INTERNAL_API_SECRET authorises Convex to the Worker.
export async function sendEmail(message: EmailMessage): Promise<Outcome> {
  const result = await callGateway("/api/internal/email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...message, from: SENDER }),
  });
  switch (result.kind) {
    case "ok": {
      // The Worker answers { ok, messageId }. The id is only for tracing, so an odd body still counts as sent.
      const body = (await result.response.json().catch(() => null)) as { messageId?: unknown } | null;
      return typeof body?.messageId === "string" ? { kind: "sent", messageId: body.messageId } : { kind: "sent" };
    }
    case "misconfigured":
      return { kind: "misconfigured", missing: result.missing, reason: result.reason };
    case "retry":
      return { kind: "retry", reason: result.reason };
    case "fatal":
      return { kind: "fatal", reason: result.reason };
  }
}

/**
 * A failed send's reason in words an admin can read: the gateway reports `/api/internal/email 422: {"ok":false,
 * "error":"E_SENDER_NOT_VERIFIED: ..."}`, which reads as `E_SENDER_NOT_VERIFIED: ... (422)`. Anything else, such as
 * a network error, passes through.
 */
export function failureReason(reason: string): string {
  const match = /^\S+ (\d{3}): ([\s\S]*)$/.exec(reason);
  if (!match) return reason.slice(0, 300);
  const [, status, body = ""] = match;
  let error: unknown;
  try {
    error = (JSON.parse(body) as { error?: unknown }).error;
  } catch {
    error = body.trim();
  }
  return `${typeof error === "string" && error ? error : "No details"} (${status})`.slice(0, 300);
}

/**
 * Sends and logs the outcome. When email isn't configured and the app runs on localhost, the link goes to the
 * deployment log instead, so local development works with no email set up. A real (https) site never logs it.
 */
export async function deliverLink(what: string, message: EmailMessage, link: string): Promise<Outcome> {
  const outcome = await sendEmail(message);
  if (outcome.kind === "misconfigured") {
    console.warn(
      `[email] ${what} not sent to ${message.to}: ${outcome.reason ?? `missing ${outcome.missing.join(", ")}`}`,
    );
    if (isLocalSite()) console.warn(`[email] local ${what} link for ${message.to}: ${link}`);
  } else if (outcome.kind !== "sent") {
    console.error(`[email] ${what} to ${message.to} failed: ${outcome.reason}`);
  }
  return outcome;
}
