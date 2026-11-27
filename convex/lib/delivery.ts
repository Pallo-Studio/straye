import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { isLocalSite } from "./env";

// Email: invites, password resets and @mention digests. Sent by whichever provider the deployment has:
//   Cloudflare Email Service    CLOUDFLARE_EMAIL_ACCOUNT_ID and CLOUDFLARE_EMAIL_API_TOKEN (its REST API)
//   SMTP                        SMTP_URL, like smtp://user:pass@host:587 or smtps://user:pass@host:465 (emailSmtp.ts)
// From EMAIL_FROM ("Straye <hello@straye.dev>" when unset). With neither configured nothing is sent, and on a
// localhost site the link goes to the deployment log instead, so local development needs no email set up.

/**
 * The result of one delivery attempt. Only `retry` is worth trying again: a 4xx means the request itself is
 * wrong, and missing configuration will not fix itself between attempts.
 */
export type Outcome =
  | { kind: "sent"; messageId?: string }
  | { kind: "retry"; reason: string }
  | { kind: "fatal"; reason: string }
  | { kind: "misconfigured"; missing: string[]; reason?: string };

export type EmailAddress = { email: string; name: string };

export type EmailMessage = { to: string; replyTo?: string; subject: string; html: string; text: string };

export type OutgoingEmail = EmailMessage & { from: EmailAddress };

export const SENDER: EmailAddress = { email: "hello@straye.dev", name: "Straye" };

export type EmailProvider =
  | { kind: "cloudflare"; accountId: string; apiToken: string }
  | { kind: "smtp"; url: string }
  | { kind: "none"; missing: string[] };

const env = (name: string) => process.env[name]?.trim() || "";

/** The provider this deployment sends with: Cloudflare when its API is configured, else SMTP, else none. */
export function emailProvider(): EmailProvider {
  const accountId = env("CLOUDFLARE_EMAIL_ACCOUNT_ID");
  const apiToken = env("CLOUDFLARE_EMAIL_API_TOKEN");
  if (accountId && apiToken) return { kind: "cloudflare", accountId, apiToken };
  const url = env("SMTP_URL");
  if (url) return { kind: "smtp", url };
  return { kind: "none", missing: ["SMTP_URL"] };
}

/** EMAIL_FROM as "Name <address>" or a bare address; the Straye sender when unset or unreadable. */
export function sender(value = env("EMAIL_FROM")): EmailAddress {
  if (!value) return SENDER;
  const named = /^\s*"?([^"<]*?)"?\s*<([^\s<>@]+@[^\s<>@]+)>\s*$/.exec(value);
  if (named) return { email: named[2] as string, name: named[1]?.trim() || SENDER.name };
  if (/^[^\s<>@]+@[^\s<>@]+$/.test(value)) return { email: value, name: SENDER.name };
  return SENDER;
}

/** Any Convex context; only an action's can reach the SMTP sender (a Node action). */
export type EmailCtx = object;

/** Cloudflare Email Service's REST API: POST /accounts/<id>/email/sending/send. */
async function sendWithCloudflare(
  provider: { accountId: string; apiToken: string },
  email: OutgoingEmail,
): Promise<Outcome> {
  let response: Response;
  try {
    response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(provider.accountId)}/email/sending/send`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${provider.apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          to: email.to,
          from: { address: email.from.email, name: email.from.name },
          ...(email.replyTo ? { reply_to: email.replyTo } : {}),
          subject: email.subject,
          html: email.html,
          text: email.text,
        }),
      },
    );
  } catch (error) {
    return { kind: "retry", reason: `network: ${error instanceof Error ? error.message : String(error)}` };
  }
  const body = (await response.json().catch(() => null)) as {
    success?: boolean;
    errors?: { code?: number; message?: string }[];
    result?: { message_id?: string } | null;
  } | null;
  if (response.ok && body?.success !== false) {
    const messageId = body?.result?.message_id;
    return messageId ? { kind: "sent", messageId } : { kind: "sent" };
  }
  const first = body?.errors?.[0];
  const error = first ? `${first.message ?? "error"}${first.code ? ` [${first.code}]` : ""}` : "No details";
  const reason = `cloudflare ${response.status}: ${JSON.stringify({ error })}`;
  // Throttling and the service having a bad moment pass; anything else is the request, token or account.
  if (response.status === 429 || (response.status >= 500 && first?.code !== 10003)) return { kind: "retry", reason };
  return { kind: "fatal", reason };
}

export async function sendEmail(ctx: EmailCtx, message: EmailMessage): Promise<Outcome> {
  const provider = emailProvider();
  const email: OutgoingEmail = { ...message, from: sender() };
  switch (provider.kind) {
    case "none":
      return { kind: "misconfigured", missing: provider.missing, reason: "No email provider is set (SMTP_URL)." };
    case "cloudflare":
      return sendWithCloudflare(provider, email);
    case "smtp": {
      const runAction = (ctx as Partial<Pick<ActionCtx, "runAction">>).runAction;
      if (!runAction) return { kind: "fatal", reason: "SMTP sends from actions only." };
      const result = await runAction(internal.emailSmtp.send, { url: provider.url, email });
      if (result.ok) return result.messageId ? { kind: "sent", messageId: result.messageId } : { kind: "sent" };
      return { kind: result.retry ? "retry" : "fatal", reason: result.reason };
    }
  }
}

/**
 * A failed send's reason in words an admin can read: a provider's `cloudflare 422: {"error":"..."}` or
 * `smtp 550: {"error":"..."}` reads as `... (422)`. Anything else, such as a network error, passes through.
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
export async function deliverLink(ctx: EmailCtx, what: string, message: EmailMessage, link: string): Promise<Outcome> {
  const outcome = await sendEmail(ctx, message);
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
