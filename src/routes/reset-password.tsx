import { Button, Field, Input, useToast } from "@straye/ui";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { AuthFrame } from "~/components/auth-frame";
import { authClient } from "~/lib/auth-client";
import { useHydrated } from "~/lib/hydrated";

type Search = { token?: string; error?: string };

export const Route = createFileRoute("/reset-password")({
  // The emailed link lands on Better Auth, which redirects here with ?token, or ?error=INVALID_TOKEN when stale.
  validateSearch: (search: Record<string, unknown>): Search => ({
    token: typeof search.token === "string" ? search.token : undefined,
    error: typeof search.error === "string" ? search.error : undefined,
  }),
  head: () => ({ meta: [{ title: "Reset your password | Straye" }] }),
  component: ResetPassword,
});

const BackToSignIn = () => (
  <>
    Remembered it?{" "}
    <Link to="/sign-in" className="text-text hover:underline">
      Back to sign in
    </Link>
  </>
);

function ResetPassword() {
  const { token, error } = Route.useSearch();
  if (error) return <LinkExpired />;
  if (token) return <ChooseNew token={token} />;
  return <RequestLink />;
}

function RequestLink() {
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email") ?? "");
    setBusy(true);
    // The answer is the same for every address, so this can't be used to find out who has an account.
    await authClient.requestPasswordReset({ email: email.trim(), redirectTo: "/reset-password" });
    setBusy(false);
    setSent(true);
  }

  if (sent) {
    return (
      <AuthFrame
        title="Check your email"
        subtitle="If that address has a Straye account, a reset link is on its way. It works once and expires in 1 hour."
        narrow
        footer={<BackToSignIn />}
      >
        <Button variant="secondary" size="lg" className="w-full" onClick={() => setSent(false)}>
          Use a different email
        </Button>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title="Reset your password"
      subtitle="We'll email you a link to choose a new one."
      footer={<BackToSignIn />}
    >
      <form method="post" onSubmit={submit} className="flex w-full flex-col gap-6">
        <Field label="Email" htmlFor="email">
          <Input
            id="email"
            name="email"
            type="email"
            required
            autoFocus
            autoComplete="email"
            placeholder="you@straye.dev"
          />
        </Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy || !hydrated}>
          {busy ? "Sending" : "Send reset link"}
        </Button>
      </form>
    </AuthFrame>
  );
}

function ChooseNew({ token }: { token: string }) {
  const navigate = useNavigate();
  const notify = useToast();
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get("password") ?? "");
    setBusy(true);
    setFailed(null);
    const { error } = await authClient.resetPassword({ newPassword: password, token });
    setBusy(false);
    if (error) {
      setFailed(
        error.code === "INVALID_TOKEN"
          ? "This link has expired. Ask for a new one."
          : (error.message ?? "That didn't save. Try again."),
      );
      return;
    }
    // Resetting signs every device out, so the new password is used right away.
    notify("Password saved. Sign in with the new one.");
    await navigate({ to: "/sign-in" });
  }

  return (
    <AuthFrame title="Choose a new password" subtitle="You'll use it to sign in from now on." footer={<BackToSignIn />}>
      <form method="post" onSubmit={submit} className="flex w-full flex-col gap-6">
        <Field
          label="New password"
          htmlFor="password"
          note={<span className="text-text-fade">8 characters or more</span>}
          error={failed}
        >
          <Input
            id="password"
            name="password"
            type="password"
            required
            minLength={8}
            autoFocus
            autoComplete="new-password"
            placeholder="Choose a password"
            aria-invalid={failed ? true : undefined}
          />
        </Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy || !hydrated}>
          {busy ? "Saving" : "Save password"}
        </Button>
      </form>
    </AuthFrame>
  );
}

function LinkExpired() {
  const navigate = useNavigate();
  return (
    <AuthFrame
      title="This link has expired"
      subtitle="Reset links work once and last 1 hour. Ask for a new one."
      narrow
      footer={<BackToSignIn />}
    >
      <Button
        variant="primary"
        size="lg"
        className="w-full"
        onClick={() => navigate({ to: "/reset-password", search: {} })}
      >
        Send a new link
      </Button>
    </AuthFrame>
  );
}
