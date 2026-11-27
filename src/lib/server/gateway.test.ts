import { describe, expect, it, vi } from "vitest";
import { handleEmail } from "./gateway";

const secret = "internal-test-secret";
const message = {
  to: "maya@fieldnote.app",
  from: { email: "hello@straye.dev", name: "Straye" },
  subject: "Join Straye team on Straye",
  html: "<p>hi</p>",
  text: "hi",
};

function post(body: unknown, auth = `Bearer ${secret}`) {
  return new Request("https://app.straye.test/api/internal/email", {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("email gateway", () => {
  it("refuses callers without the shared secret", async () => {
    const send = vi.fn();
    const response = await handleEmail(post(message, "Bearer wrong"), { EMAIL: { send }, INTERNAL_API_SECRET: secret });
    expect(response.status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses any sender but hello@straye.dev", async () => {
    const send = vi.fn();
    const response = await handleEmail(post({ ...message, from: { email: "ceo@straye.dev", name: "X" } }), {
      EMAIL: { send },
      INTERNAL_API_SECRET: secret,
    });
    expect(response.status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a valid message through the binding", async () => {
    const send = vi.fn().mockResolvedValue({ messageId: "m1" });
    const response = await handleEmail(post(message), { EMAIL: { send }, INTERNAL_API_SECRET: secret });
    expect(response.status).toBe(200);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: message.to, subject: message.subject }));
  });
});
