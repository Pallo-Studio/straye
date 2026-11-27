import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { failureReason } from "./lib/delivery";
import { envForTests, setup, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = { "tamsin@straye.dev": "admin" } as const;

/**
 * Points Convex at Cloudflare's email API, answering every email with `response`, and records what it was asked to
 * send.
 */
function gateway(response: () => Response) {
  vi.stubEnv("CLOUDFLARE_EMAIL_ACCOUNT_ID", "acct");
  vi.stubEnv("CLOUDFLARE_EMAIL_API_TOKEN", "token");
  const sent: { to: string; text: string }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (new URL(String(input)).pathname === "/client/v4/accounts/acct/email/sending/send")
      sent.push(JSON.parse(String(init?.body)));
    return response();
  });
  return sent;
}

const accepted = (messageId: string) => Response.json({ success: true, errors: [], result: { message_id: messageId } });

async function admin() {
  const t = setup();
  const { users } = await team(t, people);
  return { t, as: users["tamsin@straye.dev"].as };
}

const tokenOf = (link: string) => link.split("/join/")[1] ?? "";

describe("invite delivery", () => {
  it("records a sent email with the provider's message id", async () => {
    const { as } = await admin();
    const sent = gateway(() => accepted("msg-123"));
    const [outcome] = await as.action(api.invites.create, { emails: ["dan@linewise.io"], role: "editor" });
    expect(outcome).toEqual({ email: "dan@linewise.io", result: "sent" });
    expect(sent.map((email) => email.to)).toEqual(["dan@linewise.io"]);
    const [invite] = await as.query(api.invites.list, {});
    expect(invite?.delivery).toMatchObject({ status: "sent", messageId: "msg-123" });
    expect(invite?.delivery?.at).toBeGreaterThan(Date.now() - 60_000);
  });

  it("records a failed send with the provider's reason, and hands back the link", async () => {
    const { as } = await admin();
    gateway(() =>
      Response.json(
        { success: false, errors: [{ code: 10203, message: "email.sending.error.email.sending_disabled" }] },
        { status: 403 },
      ),
    );
    const [outcome] = await as.action(api.invites.create, { emails: ["dan@linewise.io"], role: "editor" });
    expect(outcome).toMatchObject({ result: "not_sent", why: "failed" });
    expect(outcome?.link).toMatch(/\/join\//);
    const [invite] = await as.query(api.invites.list, {});
    expect(invite?.delivery).toMatchObject({
      status: "failed",
      reason: "email.sending.error.email.sending_disabled [10203] (403)",
    });
    expect(invite?.delivery?.messageId).toBeUndefined();
  });

  it("records not configured when no email provider is set up, and says so on resend too", async () => {
    const { as } = await admin();
    const [outcome] = await as.action(api.invites.create, { emails: ["dan@linewise.io"], role: "editor" });
    expect(outcome).toMatchObject({ result: "not_sent", why: "not_configured" });
    const [invite] = await as.query(api.invites.list, {});
    expect(invite?.delivery).toMatchObject({
      status: "not_configured",
      reason: "No email provider is set (SMTP_URL).",
    });
    if (!invite) throw new Error("expected an invite");

    // Once email works, a resend replaces the record with the new send.
    gateway(() => accepted("msg-456"));
    expect(await as.action(api.invites.resend, { inviteId: invite._id })).toEqual({
      email: "dan@linewise.io",
      result: "sent",
    });
    expect((await as.query(api.invites.list, {}))[0]?.delivery).toMatchObject({ status: "sent", messageId: "msg-456" });
  });

  it("copies a fresh link without emailing, and the old link stops working", async () => {
    const { as } = await admin();
    const sent = gateway(() => accepted("msg-1"));
    await as.action(api.invites.create, { emails: ["dan@linewise.io"], role: "viewer" });
    const emailed = sent[0]?.text.match(/\/join\/([\w-]+)/)?.[1];
    if (!emailed) throw new Error("expected a join link in the email");
    expect(await as.query(api.invites.lookup, { token: emailed })).toMatchObject({ status: "valid" });

    const [invite] = await as.query(api.invites.list, {});
    if (!invite) throw new Error("expected an invite");
    const { email, link } = await as.action(api.invites.copyLink, { inviteId: invite._id });
    expect(email).toBe("dan@linewise.io");
    expect(sent).toHaveLength(1);

    const fresh = tokenOf(link);
    expect(fresh).not.toBe(emailed);
    expect(await as.query(api.invites.lookup, { token: fresh })).toMatchObject({
      status: "valid",
      email: "dan@linewise.io",
      role: "viewer",
    });
    expect(await as.query(api.invites.lookup, { token: emailed })).toMatchObject({ status: "expired" });
    expect((await as.query(api.invites.list, {}))[0]?.delivery).toMatchObject({ status: "copied" });
  });

  it("refuses copy link to anyone but an admin, and for an invite already revoked", async () => {
    const t = setup();
    const { users } = await team(t, { "tamsin@straye.dev": "admin", "soren@straye.dev": "editor" });
    const as = users["tamsin@straye.dev"].as;
    await as.action(api.invites.create, { emails: ["dan@linewise.io"], role: "viewer" });
    const [invite] = await as.query(api.invites.list, {});
    if (!invite) throw new Error("expected an invite");
    await expect(users["soren@straye.dev"].as.action(api.invites.copyLink, { inviteId: invite._id })).rejects.toThrow(
      /Only admins/,
    );
    await as.mutation(api.invites.revoke, { inviteId: invite._id });
    await expect(as.action(api.invites.copyLink, { inviteId: invite._id })).rejects.toThrow(/no longer exists/);
  });
});

describe("failureReason", () => {
  it("reads a provider's error out of its JSON body", () => {
    expect(failureReason('cloudflare 403: {"error":"email.sending.error.authentication.forbidden"}')).toBe(
      "email.sending.error.authentication.forbidden (403)",
    );
    expect(failureReason("smtp 550: Mailbox unavailable")).toBe("Mailbox unavailable (550)");
    expect(failureReason("network: fetch failed")).toBe("network: fetch failed");
  });
});
