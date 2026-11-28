import { Button, Field, Input } from "@straye/ui";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { AuthFrame, FormError, OrDivider } from "~/components/auth-frame";
import { PasskeyIcon } from "~/components/icons";
import { SignUpNote } from "~/components/sign-up-note";
import { authClient } from "~/lib/auth-client";
import { pendingOAuthQuery } from "~/lib/oauth-query";
import { forgetSession, loadSession } from "~/lib/session";

type Search = { redirect?: string };

export const Route = createFileRoute("/sign-in")({
  validateSearch: (search: Record<string, unknown>): Search => ({
    redirect: typeof search.redirect === "string" && search.redirect.startsWith("/") ? search.redirect : undefined,
  }),
  beforeLoad: async ({ context, location }) => {
    const me = await loadSession(context.queryClient);
    // An MCP client's sign-in (a signed OAuth request in the query). Better Auth's authorize endpoint is on the
    // Convex site, which never sees this browser's session (it lives in this origin's storage), so it sends
    // everyone here: someone already signed in carries on to consent from the page (below), unless the client
    // asked for a fresh sign-in (prompt=login).
    const search = location.search as Record<string, unknown>;
    if ("sig" in search) return { continueAs: me && !String(search.prompt ?? "").includes("login") ? me : null };
    // Signed in already: the dashboard, or its "no team" screen, is the place to be.
    if (me) throw redirect({ to: "/" });
    return { continueAs: null };
  },
  head: () => ({ meta: [{ title: "Sign in | Straye" }] }),
  component: SignIn,
});

function SignIn() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { redirect: next } = Route.useSearch();
  const [busy, setBusy] = useState<"passkey" | "email" | null>(null);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  // Signing in for an MCP client: Better Auth answers the sign-in with where the authorize flow goes next (the
  // consent screen), and the client's redirect plugin follows it. The page just waits.
  const [connecting, setConnecting] = useState(false);
  useEffect(() => setConnecting(pendingOAuthQuery() !== null), []);

  // Already signed in for an MCP client's request: continue the authorize flow with this session, which answers
  // with the consent screen (or straight back to the client when it was approved before).
  const { continueAs } = Route.useRouteContext();
  const [continueError, setContinueError] = useState<string | null>(null);
  useEffect(() => {
    if (!continueAs || pendingOAuthQuery() === null) return;
    let live = true;
    void authClient
      .$fetch<{ redirect?: boolean; url?: string }>("/oauth2/continue", { method: "POST", body: { postLogin: true } })
      .then(({ data, error }) => {
        if (!live) return;
        if (data?.url) window.location.assign(data.url);
        else setContinueError(error?.message ?? "This request has expired. Start connecting again from your agent.");
      });
    return () => {
      live = false;
    };
  }, [continueAs]);

  if (continueAs && pendingOAuthQuery() !== null) {
    return (
      <AuthFrame
        title="Connecting your agent"
        subtitle={continueError ?? `Signed in as ${continueAs.email}. Taking you to approve it.`}
        narrow
        footer={<SignUpNote />}
      >
        {null}
      </AuthFrame>
    );
  }

  async function done(data: unknown) {
    forgetSession(queryClient);
    const continued = data as { redirect?: boolean; url?: string } | null;
    if (continued?.redirect && continued.url && pendingOAuthQuery() !== null) {
      window.location.assign(continued.url);
      return;
    }
    // An href, not a route: where sign-in was asked from can carry a query (a prototype link's page and frame).
    await navigate({ href: next ?? "/" });
  }

  async function withPasskey() {
    setBusy("passkey");
    setPasskeyError(null);
    const { data, error } = await authClient.signIn.passkey();
    if (error) {
      setBusy(null);
      setPasskeyError("That didn't work. Use the passkey saved for Straye, or sign in with your email.");
      return;
    }
    await done(data);
    if (!connecting) setBusy(null);
  }

  async function withEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Read from the form rather than React state, so what was typed while the page was loading counts too.
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "");
    const password = String(form.get("password") ?? "");
    setBusy("email");
    setPasswordError(null);
    const { data, error } = await authClient.signIn.email({ email: email.trim(), password });
    if (error) {
      setBusy(null);
      setPasswordError(
        error.status === 429
          ? "Too many tries. Wait a minute, then try again."
          : error.status === 403 && connecting
            ? (error.message ?? "You can't connect an agent to Straye.")
            : "That email and password don't match. Try again or reset it.",
      );
      return;
    }
    await done(data);
    if (!connecting) setBusy(null);
  }

  return (
    <AuthFrame
      title="Sign in to Straye"
      subtitle={
        connecting
          ? "Sign in to connect your agent. You'll see what it can do before it gets access."
          : "Use your passkey, or your email and password."
      }
      footer={<SignUpNote />}
    >
      <div className="flex w-full flex-col gap-3">
        <Button variant="primary" size="lg" className="w-full gap-2" onClick={withPasskey} disabled={busy !== null}>
          <PasskeyIcon />
          {busy === "passkey" ? "Waiting for your passkey" : "Sign in with a passkey"}
        </Button>
        {passkeyError && <FormError>{passkeyError}</FormError>}
      </div>
      <OrDivider />
      {/* POST, never the default GET: a submit the page can't handle must not put the password in the URL. */}
      <form method="post" onSubmit={withEmail} className="flex w-full flex-col gap-6">
        <div className="flex w-full flex-col gap-3.5">
          <Field label="Email" htmlFor="email">
            <Input
              id="email"
              name="email"
              type="email"
              required
              autoComplete="username webauthn"
              placeholder="you@straye.dev"
            />
          </Field>
          <Field
            label="Password"
            htmlFor="password"
            error={passwordError}
            note={
              <Link to="/reset-password" className="text-text-2 hover:text-text">
                Forgot password?
              </Link>
            }
          >
            <Input
              id="password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
              placeholder="Your password"
              aria-invalid={passwordError ? true : undefined}
            />
          </Field>
        </div>
        <Button type="submit" variant="secondary" size="lg" className="w-full" disabled={busy !== null}>
          {busy === "email" ? "Signing in" : "Sign in with email"}
        </Button>
      </form>
    </AuthFrame>
  );
}
