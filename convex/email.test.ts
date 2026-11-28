import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { deliverLink, emailProvider, sender } from "./lib/delivery";
import { envForTests, setup, team } from "./test.setup";

// nodemailer stands in for an SMTP server: what it was asked to send, and what it answers.
const smtp = vi.hoisted(() => ({
  urls: [] as string[],
  sent: [] as Record<string, unknown>[],
  answer: async (): Promise<unknown> => ({ messageId: "<smtp-1@straye>" }),
}));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: (url: string) => {
      smtp.urls.push(url);
      return {
        sendMail: async (message: Record<string, unknown>) => {
          smtp.sent.push(message);
          return smtp.answer();
        },
        close: () => {},
      };
    },
  },
}));

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  for (const name of ["SMTP_URL", "EMAIL_FROM", "CLOUDFLARE_EMAIL_ACCOUNT_ID", "CLOUDFLARE_EMAIL_API_TOKEN"])
    vi.stubEnv(name, "");
  smtp.urls.length = 0;
  smtp.sent.length = 0;
  smtp.answer = async () => ({ messageId: "<smtp-1@straye>" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const message = { to: "dan@linewise.io", subject: "Hi", html: "<p>Hi</p>", text: "Hi" };

describe("email provider", () => {
  it("is Cloudflare when its API is configured, else SMTP, else none", () => {
    expect(emailProvider()).toEqual({ kind: "none", missing: ["SMTP_URL"] });
    vi.stubEnv("SMTP_URL", "smtp://u:p@mail.test:587");
    expect(emailProvider()).toEqual({ kind: "smtp", url: "smtp://u:p@mail.test:587" });
    vi.stubEnv("CLOUDFLARE_EMAIL_ACCOUNT_ID", "acct");
    expect(emailProvider().kind).toBe("smtp");
    vi.stubEnv("CLOUDFLARE_EMAIL_API_TOKEN", "token");
    expect(emailProvider()).toEqual({ kind: "cloudflare", accountId: "acct", apiToken: "token" });
  });

  it("sends from EMAIL_FROM, named or bare, else from Straye", () => {
    expect(sender("")).toEqual({ email: "hello@straye.dev", name: "Straye" });
    expect(sender("Canvas <canvas@example.com>")).toEqual({ email: "canvas@example.com", name: "Canvas" });
    expect(sender('"Studio Mail" <mail@example.com>')).toEqual({ email: "mail@example.com", name: "Studio Mail" });
    expect(sender("ops@example.com")).toEqual({ email: "ops@example.com", name: "Straye" });
    expect(sender("not an address")).toEqual({ email: "hello@straye.dev", name: "Straye" });
  });

  it("logs the link on a local site when nothing is configured, and sends nothing", async () => {
    vi.stubEnv("SITE_URL", "http://localhost:5178");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = vi.spyOn(globalThis, "fetch");
    expect(await deliverLink({}, "invite", message, "http://localhost:5178/join/abc")).toMatchObject({
      kind: "misconfigured",
    });
    expect(warn.mock.calls.map((call) => String(call[0]))).toContain(
      "[email] local invite link for dan@linewise.io: http://localhost:5178/join/abc",
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(smtp.sent).toEqual([]);
  });

  it("posts to Cloudflare's REST API, with the address in from.address, and retries only what passes", async () => {
    vi.stubEnv("CLOUDFLARE_EMAIL_ACCOUNT_ID", "acct");
    vi.stubEnv("CLOUDFLARE_EMAIL_API_TOKEN", "token");
    vi.stubEnv("EMAIL_FROM", "Canvas <canvas@example.com>");
    const calls: { url: string; init?: RequestInit }[] = [];
    let answer = () => Response.json({ success: true, errors: [], result: { message_id: "<cf-1@example.com>" } });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push({ url: String(input), init });
      return answer();
    });
    expect(await deliverLink({}, "invite", { ...message, replyTo: "tamsin@straye.dev" }, "link")).toEqual({
      kind: "sent",
      messageId: "<cf-1@example.com>",
    });
    expect(calls[0]?.url).toBe("https://api.cloudflare.com/client/v4/accounts/acct/email/sending/send");
    expect(new Headers(calls[0]?.init?.headers).get("Authorization")).toBe("Bearer token");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      to: "dan@linewise.io",
      from: { address: "canvas@example.com", name: "Canvas" },
      reply_to: "tamsin@straye.dev",
      subject: "Hi",
      html: "<p>Hi</p>",
      text: "Hi",
    });

    answer = () => Response.json({ success: false, errors: [{ code: 10004, message: "throttled" }] }, { status: 429 });
    expect(await deliverLink({}, "invite", message, "link")).toMatchObject({ kind: "retry" });
    answer = () =>
      Response.json({ success: false, errors: [{ code: 10001, message: "invalid_request_schema" }] }, { status: 400 });
    expect(await deliverLink({}, "invite", message, "link")).toEqual({
      kind: "fatal",
      reason: 'cloudflare 400: {"error":"invalid_request_schema [10001]"}',
    });
  });
});

describe("email over SMTP", () => {
  it("sends an invite through the Node action, with the sender and the join link", async () => {
    vi.stubEnv("SMTP_URL", "smtp://user:pass@mail.test:1025");
    vi.stubEnv("EMAIL_FROM", "Straye <hello@straye.dev>");
    const t = setup();
    const { users } = await team(t, { "tamsin@straye.dev": "admin" });
    const [outcome] = await users["tamsin@straye.dev"].as.action(api.invites.create, {
      emails: ["dan@linewise.io"],
      role: "editor",
    });
    expect(outcome).toEqual({ email: "dan@linewise.io", result: "sent" });
    expect(smtp.urls).toEqual(["smtp://user:pass@mail.test:1025"]);
    expect(smtp.sent).toHaveLength(1);
    expect(smtp.sent[0]).toMatchObject({
      to: "dan@linewise.io",
      from: { address: "hello@straye.dev", name: "Straye" },
      subject: expect.any(String),
    });
    expect(String(smtp.sent[0]?.text)).toMatch(/\/join\/[\w-]+/);
    const [invite] = await users["tamsin@straye.dev"].as.query(api.invites.list, {});
    expect(invite?.delivery).toMatchObject({ status: "sent", messageId: "<smtp-1@straye>" });
  });

  it("records a refused message as failed, with the server's reply", async () => {
    vi.stubEnv("SMTP_URL", "smtp://mail.test:1025");
    smtp.answer = async () => {
      throw Object.assign(new Error("550 Mailbox unavailable"), { responseCode: 550 });
    };
    const t = setup();
    const { users } = await team(t, { "tamsin@straye.dev": "admin" });
    const [outcome] = await users["tamsin@straye.dev"].as.action(api.invites.create, {
      emails: ["dan@linewise.io"],
      role: "editor",
    });
    expect(outcome).toMatchObject({ result: "not_sent", why: "failed" });
    const [invite] = await users["tamsin@straye.dev"].as.query(api.invites.list, {});
    expect(invite?.delivery).toMatchObject({ status: "failed", reason: "550 Mailbox unavailable (550)" });
  });

  it("can't send from a query or mutation context, which has no Node action to call", async () => {
    vi.stubEnv("SMTP_URL", "smtp://mail.test:1025");
    expect(await deliverLink({}, "reset", message, "link")).toEqual({
      kind: "fatal",
      reason: "SMTP sends from actions only.",
    });
  });
});
