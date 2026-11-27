"use node";

import { v } from "convex/values";
import { internalAction } from "./_generated/server";

// Email over SMTP (lib/delivery.ts picks it when SMTP_URL is set), in a Node action because SMTP needs a socket.
// SMTP_URL is a nodemailer connection URL: smtp://user:pass@host:587 (STARTTLS when offered), smtps://...:465.

const address = v.object({ email: v.string(), name: v.string() });

export const send = internalAction({
  args: {
    url: v.string(),
    email: v.object({
      to: v.string(),
      from: address,
      replyTo: v.optional(v.string()),
      subject: v.string(),
      html: v.string(),
      text: v.string(),
    }),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), messageId: v.union(v.null(), v.string()) }),
    v.object({ ok: v.literal(false), retry: v.boolean(), reason: v.string() }),
  ),
  handler: async (_ctx, { url, email }) => {
    // Imported here, not at the top: only an SMTP send needs it (and its sockets).
    const { default: nodemailer } = await import("nodemailer");
    const transport = nodemailer.createTransport(url);
    try {
      const info = await transport.sendMail({
        to: email.to,
        from: { address: email.from.email, name: email.from.name },
        ...(email.replyTo ? { replyTo: email.replyTo } : {}),
        subject: email.subject,
        html: email.html,
        text: email.text,
      });
      return { ok: true as const, messageId: typeof info.messageId === "string" ? info.messageId : null };
    } catch (error) {
      const failure = error as { responseCode?: number; code?: string; message?: string };
      const status = failure.responseCode;
      const message = failure.message ?? String(error);
      // 4xx replies are the server asking to try later; 5xx are permanent; no reply at all is the network.
      if (typeof status === "number")
        return {
          ok: false as const,
          retry: status < 500,
          reason: `smtp ${status}: ${JSON.stringify({ error: message })}`,
        };
      return {
        ok: false as const,
        retry: true,
        reason: `network: ${failure.code ? `${failure.code} ` : ""}${message}`,
      };
    } finally {
      transport.close();
    }
  },
});
