import { Button, Field, Input } from "@straye/ui";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { type FormEvent, useState } from "react";
import { AuthFrame, FormError } from "~/components/auth-frame";
import { authClient } from "~/lib/auth-client";
import { forgetSession, loadSession } from "~/lib/session";
import { api } from "../../convex/_generated/api";

export const Route = createFileRoute("/sign-up")({
  beforeLoad: async ({ context }) => {
    // Signed in already: the dashboard (or its confirm-your-email screen) is the place to be.
    if (await loadSession(context.queryClient)) throw redirect({ to: "/" });
  },
  head: () => ({ meta: [{ title: "Create your account | Straye" }] }),
  component: SignUp,
});

const HaveAccount = () => (
  <>
    Have an account?{" "}
    <Link to="/sign-in" className="text-text hover:underline">
      Sign in
    </Link>
  </>
);

function SignUp() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const mode = useQuery(api.onboarding.signUpMode, {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (mode?.open === false) {
    return (
      <AuthFrame
        title="Straye is invite only"
        subtitle="Accounts here are made from an invite. Ask someone on the team to send you one."
        narrow
        footer={<HaveAccount />}
      >
        {null}
      </AuthFrame>
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // From the form, not React state, so what was typed while the page was loading counts too.
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    setBusy(true);
    setError(null);
    const { error: failed } = await authClient.signUp.email({ email, password, name });
    if (failed) {
      setBusy(false);
      setError(
        failed.code === "PASSWORD_TOO_SHORT"
          ? "Use 8 characters or more."
          : failed.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" || failed.code === "USER_ALREADY_EXISTS"
            ? "That email already has an account. Sign in instead, or reset the password."
            : failed.status === 429
              ? "Too many tries. Wait a minute, then try again."
              : (failed.message ?? "That didn't work. Try again."),
      );
      return;
    }
    // Signed in, not confirmed yet: the app shows the check-your-email screen until the link is opened.
    forgetSession(queryClient);
    await navigate({ to: "/" });
  }

  return (
    <AuthFrame
      title="Create your account"
      subtitle="Free for 2 editors, with your own workspace. No card needed."
      footer={<HaveAccount />}
    >
      {/* POST, never the default GET: a submit the page can't handle must not put the password in the URL. */}
      <form method="post" onSubmit={submit} className="flex w-full flex-col gap-6">
        <div className="flex w-full flex-col gap-3.5">
          <Field label="Your name" htmlFor="name">
            <Input id="name" name="name" required autoFocus autoComplete="name" maxLength={80} />
          </Field>
          <Field label="Email" htmlFor="email">
            <Input id="email" name="email" type="email" required autoComplete="email" placeholder="you@studio.com" />
          </Field>
          <Field
            label="Password"
            htmlFor="password"
            note={<span className="text-text-fade">8 characters or more</span>}
          >
            <Input
              id="password"
              name="password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              placeholder="Choose a password"
            />
          </Field>
          {error && <FormError>{error}</FormError>}
        </div>
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy}>
          {busy ? "Creating your account" : "Create account"}
        </Button>
      </form>
    </AuthFrame>
  );
}
