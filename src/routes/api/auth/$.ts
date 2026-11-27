import { createFileRoute } from "@tanstack/react-router";
import { handler } from "~/lib/auth-server";

// Proxies Better Auth to Convex so the session cookie is set on this app's own origin.
export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: ({ request }) => handler(request),
      POST: ({ request }) => handler(request),
    },
  },
});
