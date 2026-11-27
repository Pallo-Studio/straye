// The email gateway contract: Convex POSTs this to the Worker's /api/internal/email, which sends it with the
// EMAIL binding. Shared by both sides; no Convex imports here.

// Canvas only sends invites and password resets, both from the studio's main address.
export const ALLOWED_SENDERS = ["hello@straye.dev"] as const;

export type GatewayEmail = {
  to: string;
  from: { email: string; name: string };
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
};

const address = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export type ParsedEmail = { ok: true; email: GatewayEmail } | { ok: false; status: 400 | 403; reason: string };

/** Validates an untrusted JSON body. Only the two Straye senders are allowed, whatever the caller asks for. */
export function parseGatewayEmail(body: unknown): ParsedEmail {
  if (typeof body !== "object" || body === null) return { ok: false, status: 400, reason: "Expected a JSON object." };
  const input = body as Record<string, unknown>;
  const from = input.from as Record<string, unknown> | undefined;
  const str = (value: unknown) => (typeof value === "string" ? value : undefined);

  const to = str(input.to)?.trim();
  const fromEmail = str(from?.email)?.trim().toLowerCase();
  const fromName = str(from?.name)?.trim();
  const replyTo = str(input.replyTo)?.trim();
  const subject = str(input.subject);
  const html = str(input.html);
  const text = str(input.text);

  if (!to || !address.test(to)) return { ok: false, status: 400, reason: "`to` must be one email address." };
  if (!fromEmail || !fromName) return { ok: false, status: 400, reason: "`from` needs an email and a name." };
  if (!(ALLOWED_SENDERS as readonly string[]).includes(fromEmail)) {
    return { ok: false, status: 403, reason: "That sender isn't allowed." };
  }
  if (replyTo !== undefined && !address.test(replyTo)) return { ok: false, status: 400, reason: "Invalid `replyTo`." };
  if (!subject || subject.length > 300) return { ok: false, status: 400, reason: "`subject` is required." };
  if (!html || !text) return { ok: false, status: 400, reason: "Both `html` and `text` are required." };

  return { ok: true, email: { to, from: { email: fromEmail, name: fromName }, replyTo, subject, html, text } };
}

/** Binding error codes worth retrying (per the Email Service docs); everything else is a request problem. */
export const RETRYABLE_SEND_ERRORS = new Set([
  "E_RATE_LIMIT_EXCEEDED",
  "E_DAILY_LIMIT_EXCEEDED",
  "E_DELIVERY_FAILED",
  "E_INTERNAL_SERVER_ERROR",
]);
