import { Button, Field, Input } from "@straye/ui";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useAction } from "convex/react";
import { type FormEvent, useState } from "react";
import { AuthFrame } from "~/components/auth-frame";
import { useHydrated } from "~/lib/hydrated";
import { api } from "../../convex/_generated/api";

// Bootstrap: the first admin has nobody to invite them. An address in ADMIN_EMAILS gets an admin invite link by
// email and joins through /join like everyone else. Not linked from anywhere: the admins know the address.
export const Route = createFileRoute("/setup")({
  head: () => ({ meta: [{ title: "Set up | Straye" }] }),
  component: Setup,
});

function Setup() {
  const requestSetup = useAction(api.invites.requestSetup);
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email") ?? "");
    setBusy(true);
    await requestSetup({ email: email.trim() }).catch(() => null);
    setBusy(false);
    setSent(true);
  }

  const footer = (
    <>
      Have an account?{" "}
      <Link to="/sign-in" className="text-text hover:underline">
        Sign in
      </Link>
    </>
  );

  if (sent) {
    return (
      <AuthFrame
        title="Check your email"
        subtitle="If that address is a Straye admin, a setup link is on its way. It lasts 7 days."
        narrow
        footer={footer}
      />
    );
  }

  return (
    <AuthFrame
      title="Set up Straye"
      subtitle="Admins get a link to create their account. Everyone else joins from an invite."
      narrow
      footer={footer}
    >
      <form method="post" onSubmit={submit} className="flex w-full flex-col gap-6">
        <Field label="Admin email" htmlFor="email">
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
          {busy ? "Sending" : "Email me a setup link"}
        </Button>
      </form>
    </AuthFrame>
  );
}
