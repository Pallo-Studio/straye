import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { MENTION_WINDOW_MS } from "./mentions";
import { envForTests, setup, team } from "./test.setup";

beforeEach(() => {
  vi.useFakeTimers();
  for (const [name, value] of Object.entries({
    ...envForTests,
    CLOUDFLARE_EMAIL_ACCOUNT_ID: "acct",
    CLOUDFLARE_EMAIL_API_TOKEN: "token",
  })) {
    vi.stubEnv(name, value);
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = {
  "tamsin@straye.dev": "admin",
  "soren@straye.dev": "editor",
  "maya@fieldnote.app": "viewer",
} as const;

function emails() {
  const sent: { to: string; subject: string; text: string }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (new URL(String(input)).pathname === "/client/v4/accounts/acct/email/sending/send")
      sent.push(JSON.parse(String(init?.body)));
    return Response.json({ success: true, result: { message_id: "m" } });
  });
  return sent;
}

async function scene() {
  const t = setup();
  const { users } = await team(t, people);
  const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Buddy" });
  const comment = (as: keyof typeof users, body: string, mentions: (keyof typeof users)[]) =>
    users[as].as.mutation(api.comments.create, {
      fileId,
      pageId: "p",
      offset: { x: 0, y: 0 },
      x: 0,
      y: 0,
      body,
      mentions: mentions.map((email) => users[email].userId),
    });
  return { t, users, fileId, comment };
}

describe("mention emails", () => {
  it("batch a burst of mentions into one email per person, with links that open each thread", async () => {
    const { t, users, fileId, comment } = await scene();
    const sent = emails();
    const first = await comment("soren@straye.dev", "@maya can you check the pane", ["maya@fieldnote.app"]);
    await users["tamsin@straye.dev"].as.mutation(api.comments.reply, {
      threadId: first,
      body: "@maya and the header too",
      mentions: [users["maya@fieldnote.app"].userId],
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("maya@fieldnote.app");
    expect(sent[0]?.subject).toBe("2 new mentions in Buddy");
    expect(sent[0]?.text).toContain("@maya can you check the pane");
    expect(sent[0]?.text).toContain(`/file/${fileId}#comment-${first}`);

    // A later mention starts a new window.
    await comment("soren@straye.dev", "@maya one more", ["maya@fieldnote.app"]);
    vi.advanceTimersByTime(MENTION_WINDOW_MS);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.subject).toBe("soren mentioned you in Buddy");
  });

  it("never email authors about their own comments, and edits only email the newly mentioned", async () => {
    const { t, users, comment } = await scene();
    const sent = emails();
    const threadId = await comment("soren@straye.dev", "@soren note to self", ["soren@straye.dev"]);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sent).toEqual([]);

    const [first] = (await users["soren@straye.dev"].as.query(api.comments.thread, { threadId })) ?? [];
    if (!first) throw new Error("no comment");
    const edit = (mentions: (keyof typeof users)[]) =>
      users["soren@straye.dev"].as.mutation(api.comments.edit, {
        commentId: first._id,
        body: "@soren @tamsin note",
        mentions: mentions.map((email) => users[email].userId),
      });
    await edit(["soren@straye.dev", "tamsin@straye.dev"]);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await edit(["soren@straye.dev", "tamsin@straye.dev"]);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sent.map((email) => email.to)).toEqual(["tamsin@straye.dev"]);
  });
});
