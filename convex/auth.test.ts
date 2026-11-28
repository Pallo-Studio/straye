import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import { envForTests, invite, setup, signUp, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  // Email is not configured in tests: sends are skipped and logged, never attempted.
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const password = "correct horse battery";

async function memberFor(t: ReturnType<typeof setup>, email: string) {
  const members = await t.run((ctx) => ctx.db.query("members").collect());
  return members.find((member) => member.email === email) ?? null;
}

describe("invite-only sign-up (SIGNUP=invite)", () => {
  beforeEach(() => vi.stubEnv("SIGNUP", "invite"));

  it("refuses sign-up with no invite at all", async () => {
    const t = setup();
    const response = await signUp(t, { email: "stranger@example.com", password, name: "Stranger" });
    expect(response.status).toBe(403);
    expect(await memberFor(t, "stranger@example.com")).toBeNull();
  });

  it("refuses an invited address that doesn't present the invite token", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    await invite(t, teamId, "maya@fieldnote.app");
    const response = await signUp(t, { email: "maya@fieldnote.app", password, name: "Maya" });
    expect(response.status).toBe(403);
  });
});

/** The confirm link logged for an address (no email provider in tests, and the test site is local). */
function confirmLinkFor(email: string): string | null {
  const calls = (console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
  const line = calls
    .map(([message]) => String(message))
    .reverse()
    .find((message) => message.includes("email confirmation link") && message.includes(email));
  return line?.match(/https?:\/\/\S+/)?.[0] ?? null;
}

/** A client acting as the account the sign-up made, through its real session. */
async function asSignedUp(t: ReturnType<typeof setup>, email: string) {
  const { userId, sessionId } = await t.run(async (ctx) => {
    const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    })) as { _id: string };
    const session = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "session",
      where: [{ field: "userId", value: user._id }],
    })) as { _id: string };
    return { userId: user._id, sessionId: session._id };
  });
  return { as: t.withIdentity({ subject: userId, sessionId, email }), userId };
}

describe("open sign-up", () => {
  beforeEach(() => vi.stubEnv("SITE_URL", "http://localhost:5178"));

  it("makes an account with a workspace of its own, usable once the address is confirmed", async () => {
    const t = setup();
    const response = await signUp(t, { email: "Rin@Example.com", password, name: "Rin Tanaka" });
    expect(response.status).toBe(200);

    const member = await memberFor(t, "rin@example.com");
    expect(member).toMatchObject({ role: "admin", name: "Rin Tanaka" });
    const workspace = await t.run((ctx) => ctx.db.get(member?.teamId as never));
    // Billing is off in tests (no Creem keys), so the workspace has no seat limit.
    expect(workspace).toMatchObject({ name: "Rin's workspace", kind: "controller" });
    expect(workspace).not.toHaveProperty("seatLimit");

    // Not confirmed yet: signed in, but no workspace access.
    const rin = await asSignedUp(t, "rin@example.com");
    expect(await rin.as.query(api.auth.me, {})).toMatchObject({ verified: false, team: null });

    const link = confirmLinkFor("rin@example.com");
    expect(link).toMatch(/^http:\/\/localhost:5178\/verify-email\?token=/);
    const token = new URL(link as string).searchParams.get("token") as string;
    const confirmed = await t.fetch(`/api/auth/verify-email?token=${encodeURIComponent(token)}`, {
      headers: { Origin: "http://localhost:5178" },
    });
    expect(confirmed.status).toBe(200);
    expect(await rin.as.query(api.auth.me, {})).toMatchObject({
      verified: true,
      team: { id: member?.teamId, name: "Rin's workspace", role: "admin" },
    });
  });

  it("gives a new workspace the Free plan's two seats where billing is on", async () => {
    vi.stubEnv("CREEM_API_KEY", "creem_test_x");
    vi.stubEnv("CREEM_WEBHOOK_SECRET", "whsec_x");
    const t = setup();
    expect((await signUp(t, { email: "ana@example.com", password, name: "Ana" })).status).toBe(200);
    const member = await memberFor(t, "ana@example.com");
    expect(await t.run((ctx) => ctx.db.get(member?.teamId as never))).toMatchObject({ seatLimit: 2 });
  });

  it("doesn't spend an invite for an address nobody has confirmed", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    const { inviteId } = await invite(t, teamId, "maya@fieldnote.app");
    const response = await signUp(t, { email: "maya@fieldnote.app", password, name: "Someone" });
    expect(response.status).toBe(200);

    const members = await t.run((ctx) => ctx.db.query("members").collect());
    expect(members.filter((row) => row.teamId === teamId).map((row) => row.email)).toEqual(["tamsin@straye.dev"]);
    expect((await t.run((ctx) => ctx.db.get(inviteId)))?.acceptedAt).toBeUndefined();
    const someone = await asSignedUp(t, "maya@fieldnote.app");
    expect(await someone.as.query(api.onboarding.pendingForMe, {})).toEqual([]);
    await expect(someone.as.mutation(api.onboarding.acceptPending, { inviteId })).rejects.toThrow(/Confirm your email/);
  });

  it("still refuses a sign-up carrying a token that isn't a live invite for the address", async () => {
    const t = setup();
    const response = await signUp(t, { email: "x@example.com", password, name: "X", inviteToken: "made-up" });
    expect(response.status).toBe(403);
  });

  it("refuses a real token used for a different address", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    const { token } = await invite(t, teamId, "maya@fieldnote.app");
    const response = await signUp(t, { email: "someone@else.com", password, name: "X", inviteToken: token });
    expect(response.status).toBe(403);
  });

  it("accepts a live invite: joins the team with the invited role and gets a Scratchpad", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    const { token, inviteId } = await invite(t, teamId, "maya@fieldnote.app", { role: "viewer" });
    const response = await signUp(t, {
      email: "Maya@Fieldnote.app",
      password,
      name: "Maya Okonkwo",
      inviteToken: token,
    });
    expect(response.status).toBe(200);

    const member = await memberFor(t, "maya@fieldnote.app");
    expect(member).toMatchObject({ teamId, role: "viewer", name: "Maya Okonkwo" });
    const spent = await t.run((ctx) => ctx.db.get(inviteId));
    expect(spent?.acceptedAt).toBeTypeOf("number");
    const scratchpads = await t.run((ctx) =>
      ctx.db
        .query("files")
        .withIndex("by_owner", (q) => q.eq("ownerId", member?.userId))
        .collect(),
    );
    expect(scratchpads).toHaveLength(1);
    expect(scratchpads[0]?.isScratchpad).toBe(true);

    // The link is spent: it can't be used again, and the join page says it was used rather than expired.
    const again = await signUp(t, { email: "maya@fieldnote.app", password, name: "Maya", inviteToken: token });
    expect(again.status).not.toBe(200);
    expect(await t.query(api.invites.lookup, { token })).toEqual({ status: "used", email: "maya@fieldnote.app" });
  });

  it("refuses an expired invite and shows it as expired", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    const { token } = await invite(t, teamId, "dan@linewise.io", { expiresAt: Date.now() - 1000 });
    expect((await t.query(api.invites.lookup, { token })).status).toBe("expired");
    const response = await signUp(t, { email: "dan@linewise.io", password, name: "Dan", inviteToken: token });
    expect(response.status).toBe(403);
    expect(await memberFor(t, "dan@linewise.io")).toBeNull();
  });

  it("refuses a revoked invite", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    const { token } = await invite(t, teamId, "dan@linewise.io", { revokedAt: Date.now() });
    expect((await t.query(api.invites.lookup, { token })).status).toBe("expired");
    const response = await signUp(t, { email: "dan@linewise.io", password, name: "Dan", inviteToken: token });
    expect(response.status).toBe(403);
  });

  it("expires invites after 7 days", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    const { token } = await invite(t, teamId, "dan@linewise.io");
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start + 6 * 24 * 3_600_000 });
    try {
      expect((await t.query(api.invites.lookup, { token })).status).toBe("valid");
      vi.setSystemTime(start + 7 * 24 * 3_600_000 + 1000);
      expect((await t.query(api.invites.lookup, { token })).status).toBe("expired");
      expect(await t.query(internal.invites.pendingFor, { email: "dan@linewise.io" })).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the database hook refuses to create an account with no live invite, whatever the path", async () => {
    vi.stubEnv("SIGNUP", "invite");
    const { createAuthOptions } = await import("./auth");
    const t = setup();
    await t.run(async (ctx) => {
      const options = createAuthOptions(ctx as never);
      const now = new Date();
      const user = {
        id: "x",
        email: "nobody@example.com",
        name: "",
        emailVerified: false,
        createdAt: now,
        updatedAt: now,
      };
      expect(await options.databaseHooks.user.create.before(user as never, null)).toBe(false);
    });
  });
});

describe("rejoining", () => {
  it("lets a removed member with a new invite join again once signed in, and nobody without one", async () => {
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin", "maya@fieldnote.app": "viewer" });
    const maya = users["maya@fieldnote.app"];
    await users["tamsin@straye.dev"].as.mutation(api.members.remove, { memberId: maya.memberId });

    expect(await maya.as.query(api.onboarding.pendingForMe, {})).toEqual([]);
    await expect(maya.as.mutation(api.onboarding.acceptPending, {})).rejects.toThrow(/expired/);

    await invite(t, teamId, "maya@fieldnote.app", { role: "editor" });
    expect(await maya.as.query(api.onboarding.pendingForMe, {})).toMatchObject([
      { teamName: "Straye team", role: "editor" },
    ]);
    await maya.as.mutation(api.onboarding.acceptPending, {});
    expect(await memberFor(t, "maya@fieldnote.app")).toMatchObject({ role: "editor", teamId });
  });
});

describe("bootstrap", () => {
  it("lets an allowlisted address create the team and its own admin invite, and nobody else", async () => {
    const t = setup();
    await t.action(api.invites.requestSetup, { email: "someone@example.com" });
    expect(await t.run((ctx) => ctx.db.query("teams").collect())).toHaveLength(0);

    await t.action(api.invites.requestSetup, { email: "Soren@Straye.dev" });
    const teams = await t.run((ctx) => ctx.db.query("teams").collect());
    expect(teams).toHaveLength(1);
    const invites = await t.run((ctx) => ctx.db.query("invites").collect());
    expect(invites).toMatchObject([{ email: "soren@straye.dev", role: "admin", teamId: teams[0]?._id }]);
  });
});
