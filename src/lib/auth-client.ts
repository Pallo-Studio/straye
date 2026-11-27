import { passkeyClient } from "@better-auth/passkey/client";
import { convexClient } from "@convex-dev/better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { oauthQueryClient } from "./oauth-query";

// Same origin: /api/auth/* is proxied to Convex, so the session cookie is first party. The OAuth query client
// carries an MCP client's signed sign-in request (on /sign-in and /oauth/consent) into sign-in and consent calls,
// so signing in picks up where the MCP client's authorize request left off. It does nothing on other pages.
export const authClient = createAuthClient({
  plugins: [convexClient(), passkeyClient(), oauthQueryClient()],
});
