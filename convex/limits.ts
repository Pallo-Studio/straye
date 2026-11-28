import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { limitOrThrow } from "./lib/limits";

/**
 * One auth attempt against its limit (auth.ts hooks): sign-ups per client address, sign-ins and emailed links per
 * address. Throws a rate_limited error the hook turns into a 429.
 */
export const authAttempt = internalMutation({
  args: { kind: v.union(v.literal("signUp"), v.literal("signIn"), v.literal("emailLink")), key: v.string() },
  returns: v.null(),
  handler: async (ctx, { kind, key }) => {
    if (kind === "signUp") {
      // Without a client address, every sign-up shares one generous bucket instead.
      await limitOrThrow(ctx, key ? "signUp" : "signUpEveryone", key || "everyone");
    } else {
      await limitOrThrow(ctx, kind, key);
    }
    return null;
  },
});
