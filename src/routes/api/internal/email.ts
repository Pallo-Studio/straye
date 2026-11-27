import { createFileRoute } from "@tanstack/react-router";
import { bindings } from "~/lib/server/bindings";
import { handleEmail } from "~/lib/server/gateway";

export const Route = createFileRoute("/api/internal/email")({
  server: { handlers: { POST: ({ request }) => handleEmail(request, bindings()) } },
});
