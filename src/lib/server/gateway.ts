import { bearerMatches } from "../../../convex/lib/crypto";
import { parseGatewayEmail, RETRYABLE_SEND_ERRORS } from "../../../convex/lib/emailContract";

// Request handlers for the Worker routes, written against the bindings they need rather than the global env, so
// they can be tested without a Worker runtime. The route files under src/routes only wire these up.

export type Bindings = {
  EMAIL: Pick<SendEmail, "send">;
  INTERNAL_API_SECRET?: string;
};

const json = (body: unknown, status = 200) => Response.json(body, { status });
const fail = (status: number, error: string) => json({ ok: false, error }, status);

/** POST /api/internal/email. Answers only to Convex, which holds the same secret. */
export async function handleEmail(request: Request, env: Bindings): Promise<Response> {
  if (!env.INTERNAL_API_SECRET) return fail(503, "INTERNAL_API_SECRET is not set on the Worker.");
  if (!bearerMatches(request.headers.get("Authorization"), env.INTERNAL_API_SECRET)) return fail(401, "Unauthorized.");

  const parsed = parseGatewayEmail(await request.json().catch(() => null));
  if (!parsed.ok) return fail(parsed.status, parsed.reason);

  const { email } = parsed;
  try {
    const result = await env.EMAIL.send({
      to: email.to,
      from: email.from,
      ...(email.replyTo ? { replyTo: email.replyTo } : {}),
      subject: email.subject,
      html: email.html,
      text: email.text,
    });
    return json({ ok: true, messageId: result.messageId });
  } catch (error) {
    const code = (error as { code?: string }).code ?? "E_UNKNOWN";
    const message = error instanceof Error ? error.message : String(error);
    // 503 tells Convex to back off and retry; 422 tells it the message itself will never go through.
    return fail(RETRYABLE_SEND_ERRORS.has(code) ? 503 : 422, `${code}: ${message}`);
  }
}
