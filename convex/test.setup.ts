/// <reference types="vite/client" />
import batchedReplayTest from "@convex-dev/batched-replay/test";
import presenceTest from "@convex-dev/presence/test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import workpoolTest from "@convex-dev/workpool/test";
import { convexTest } from "convex-test";
import { beforeAll } from "vitest";
import { components } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import authSchema from "./betterAuth/schema";
import { sha256Hex } from "./lib/crypto";
import { INVITE_TTL } from "./lib/invites";
import schema from "./schema";

// Every module the deployment would load, plus _generated, so convex-test resolves `internal.*` references
// the same way. Vite's glob has no extglob, so the multi-dot files Convex skips are excluded explicitly, and the
// locally installed auth component is registered on its own below.
export const modules = import.meta.glob([
  "./**/*.ts",
  "./_generated/*.js",
  "!./**/*.test.ts",
  "!./**/*.setup.ts",
  "!./**/*.d.ts",
  "!./convex.config.ts",
  "!./betterAuth/**",
]);

const authModules = import.meta.glob([
  "./betterAuth/**/*.ts",
  "!./betterAuth/auth.ts",
  "!./betterAuth/convex.config.ts",
]);

// convex-test imports these lazily, on the first function a test runs, so the first test in every file used to pay
// for loading and transforming every module: about 0.9 s on an idle machine, and past Vitest's 5 s test timeout on a
// busy or cold one, which is the timeout builders saw on "the first test per file". Loading them in a hook, with its
// own generous timeout, keeps that cost out of every test's budget. Any file that imports this setup gets the hook.
beforeAll(async () => {
  await Promise.all([...Object.values(modules), ...Object.values(authModules)].map((load) => load()));
}, 120_000);

export function setup() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", authSchema, authModules);
  presenceTest.register(t, "presence");
  batchedReplayTest.register(t, "batchedReplay");
  workpoolTest.register(t, "docWork");
  rateLimiterTest.register(t, "rateLimiter");
  return t;
}

export type T = ReturnType<typeof setup>;

export const SITE = "https://app.straye.test";

/** The deployment's own site (CONVEX_SITE_URL), where Better Auth runs. Tests that need it stub it themselves. */
export const CONVEX_SITE = "https://api.straye.test";

export const envForTests = {
  SITE_URL: SITE,
  BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth-0123456789",
  ADMIN_EMAILS: "tamsin@straye.dev, Soren@straye.dev",
} as const;

/** Creates a Better Auth user and live session, returning a client acting as that user. */
export async function signedIn(t: T, email: string) {
  const now = Date.now();
  const { userId, sessionId } = await t.run(async (ctx) => {
    const user = (await ctx.runMutation(components.betterAuth.adapter.create, {
      input: { model: "user", data: { name: "", email, emailVerified: true, createdAt: now, updatedAt: now } },
    })) as { _id: string };
    const session = (await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: "session",
        data: { token: `token-${email}`, userId: user._id, expiresAt: now + 3_600_000, createdAt: now, updatedAt: now },
      },
    })) as { _id: string };
    return { userId: user._id, sessionId: session._id };
  });
  return { as: t.withIdentity({ subject: userId, sessionId, email }), userId };
}

type Person = { as: ReturnType<T["withIdentity"]>; userId: string; memberId: Id<"members"> };

/**
 * A team, with the listed people as signed-in members. Without `kind` it is the controller's own (a controller); pass
 * `kind: "client"` for a client workspace. `users` adds people who already have accounts (from another team()) as
 * members of this one too.
 */
export async function team<const P extends Record<string, "admin" | "editor" | "viewer" | "guest">>(
  t: T,
  people: P,
  options: { name?: string; kind?: "controller" | "client"; users?: Record<string, Person> } = {},
) {
  const teamId = await t.run((ctx) =>
    ctx.db.insert("teams", {
      name: options.name ?? (options.kind === "client" ? "Acme" : "Straye team"),
      defaultFileAccess: "team",
      ...(options.kind ? { kind: options.kind } : {}),
    }),
  );
  const users = {} as { [K in keyof P]: Person };
  for (const [email, role] of Object.entries(people) as [keyof P & string, P[keyof P]][]) {
    const known = options.users?.[email];
    const { as, userId } = known ?? (await signedIn(t, email));
    const memberId = await t.run((ctx) =>
      ctx.db.insert("members", { teamId, userId, email, name: email.split("@")[0] ?? email, role, lastSeenAt: 0 }),
    );
    users[email] = { as, userId, memberId };
  }
  return { teamId, users };
}

/** Stores an invite for `email` and returns the raw token its link would carry. */
export async function invite(
  t: T,
  teamId: Id<"teams">,
  email: string,
  options: { role?: "admin" | "editor" | "viewer" | "guest"; expiresAt?: number; revokedAt?: number } = {},
) {
  const token = `test-token-${email}-${Math.random().toString(36).slice(2)}`;
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const inviteId = await t.run((ctx) =>
    ctx.db.insert("invites", {
      teamId,
      email,
      role: options.role ?? "editor",
      tokenHash,
      sentAt: now,
      expiresAt: options.expiresAt ?? now + INVITE_TTL,
      inviterName: "Tamsin",
      ...(options.revokedAt ? { revokedAt: options.revokedAt } : {}),
    }),
  );
  return { token, inviteId };
}

/** Posts to Better Auth's email sign-up through the real HTTP routes. */
export function signUp(t: T, body: Record<string, unknown>) {
  return t.fetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: SITE },
    body: JSON.stringify(body),
  });
}

const asBytes = (body: Uint8Array | string) => (typeof body === "string" ? new TextEncoder().encode(body) : body);

/** Puts bytes in Convex storage as a browser upload would (POST to an upload URL), returning the storage id. */
export function uploaded(t: T, body: Uint8Array | string, type: string) {
  const bytes = asBytes(body);
  return t.run((ctx) => ctx.storage.store(new Blob([bytes.slice().buffer as ArrayBuffer], { type })));
}

/** Stores a blob under `key`, as lib/blobStore.ts does with Convex storage. */
export async function storeBlob(
  t: T,
  key: string,
  body: Uint8Array | string,
  contentType = "application/octet-stream",
) {
  const bytes = asBytes(body);
  const storageId = await uploaded(t, bytes, contentType);
  await t.run((ctx) => ctx.db.insert("blobs", { key, storageId, size: bytes.byteLength, contentType, meta: {} }));
  return storageId;
}

/** Every stored blob's key, sorted. */
export async function blobKeys(t: T): Promise<string[]> {
  return (await t.run((ctx) => ctx.db.query("blobs").collect())).map((row) => row.key).sort();
}
