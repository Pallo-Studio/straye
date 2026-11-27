import { defineComponent } from "convex/server";

// Locally installed Better Auth component: needed because the passkey plugin's table is no longer part of the
// packaged component schema (removed in @convex-dev/better-auth 0.11).
const component = defineComponent("betterAuth");

export default component;
