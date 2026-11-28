import { Button } from "@straye/ui";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { AuthFrame } from "~/components/auth-frame";
import { authClient } from "~/lib/auth-client";
import { forgetSession } from "~/lib/session";

type Search = { token?: string };

export const Route = createFileRoute("/verify-email")({
  // The confirm-your-email link (convex/auth.ts emailVerification) opens this page with its token.
  validateSearch: (search: Record<string, unknown>): Search => ({
    token: typeof search.token === "string" ? search.token : undefined,
  }),
  head: () => ({ meta: [{ title: "Confirm your email | Straye" }] }),
  component: VerifyEmail,
});

function VerifyEmail() {
  const { token } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState(!token);
  const started = useRef(false);

  useEffect(() => {
    // Once, even under StrictMode's second run: a token is spent by the first.
    if (!token || started.current) return;
    started.current = true;
    void authClient.verifyEmail({ query: { token } }).then(async ({ error }) => {
      if (error) {
        setFailed(true);
        return;
      }
      // Confirmed, and signed in (Better Auth signs in on confirming): the dashboard, from a fresh session.
      forgetSession(queryClient);
      await navigate({ to: "/", reloadDocument: true });
    });
  }, [token, navigate, queryClient]);

  if (failed) {
    return (
      <AuthFrame
        title="This link has expired"
        subtitle="Confirm links last 24 hours. Sign in and we'll send you a new one."
        narrow
        footer="Confirm links work once."
      >
        <Link to="/sign-in" className="w-full">
          <Button variant="primary" size="lg" className="w-full">
            Sign in
          </Button>
        </Link>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="Confirming your email" subtitle="One moment." narrow footer="Confirm links work once.">
      {null}
    </AuthFrame>
  );
}
