import { convexQuery } from "@convex-dev/react-query";
import { Button, Field, Input } from "@straye/ui";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { type FormEvent, useState } from "react";
import { AuthFrame, FormError } from "~/components/auth-frame";
import { authClient } from "~/lib/auth-client";
import { errorMessage, expiresIn, shortDate } from "~/lib/format";
import { useHydrated } from "~/lib/hydrated";
import { forgetSession } from "~/lib/session";
import { api } from "../../convex/_generated/api";

const lookup = (token: string) => convexQuery(api.invites.lookup, { token });

export const Route = createFileRoute("/join/$token")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(lookup(params.token)),
  head: () => ({ meta: [{ title: "Join | Straye" }] }),
  component: Join,
});

const roleName = { admin: "an Admin", editor: "an Editor", viewer: "a Viewer", guest: "a Guest" } as const;
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

function Join() {
  const { token } = Route.useParams();
  const { data: invite } = useSuspenseQuery(lookup(token));
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Whether someone is signed in already, read live over the socket (the page itself is public).
  const auth = useConvexAuth();
  const session = useQuery(api.auth.me, auth.isAuthenticated ? {} : "skip");
  const accept = useMutation(api.onboarding.acceptPending);

  if (invite.status === "used") {
    return (
      <AuthFrame
        title="You've already joined"
        subtitle="This invite already made your account. Sign in to open the team's files."
        narrow
        footer={`Invite for ${invite.email}.`}
      >
        <Button variant="primary" size="lg" className="w-full" onClick={() => navigate({ to: "/sign-in" })}>
          Sign in
        </Button>
      </AuthFrame>
    );
  }

  if (invite.status === "expired") {
    const who = invite.inviterName ? firstName(invite.inviterName) : "an admin";
    return (
      <AuthFrame
        title="This invite has expired"
        subtitle={`Invites last 7 days. Ask ${who} to send you a new one.`}
        narrow
        footer={
          invite.email && invite.sentAt
            ? `Sent to ${invite.email} on ${shortDate(invite.sentAt)}.`
            : "Straye is invite only."
        }
      >
        <Button variant="secondary" size="lg" className="w-full" onClick={() => navigate({ to: "/sign-in" })}>
          Back to sign in
        </Button>
      </AuthFrame>
    );
  }

  const email = invite.email;

  // Someone who already has an account (invited to a second workspace, or invited again) joins from here signed in.
  if (session && session.email.toLowerCase() === email) {
    return (
      <AuthFrame
        title={`Join ${invite.teamName}`}
        subtitle={
          invite.inviterName
            ? `${firstName(invite.inviterName)} invited you as ${roleName[invite.role]}. You're signed in, so one click joins.`
            : `You're joining as ${roleName[invite.role]}.`
        }
        narrow
        footer={`Signed in as ${session.email}.`}
      >
        <Button variant="primary" size="lg" className="w-full" disabled={busy} onClick={() => void joinSignedIn()}>
          {busy ? "Joining" : `Join ${invite.teamName}`}
        </Button>
        {error && <FormError>{error}</FormError>}
      </AuthFrame>
    );
  }
  if (session) {
    return (
      <AuthFrame
        title="This invite is for someone else"
        subtitle={`It was sent to ${email}, and you're signed in as ${session.email}. Sign out to use it.`}
        narrow
        footer="Straye is invite only."
      >
        <Button
          variant="secondary"
          size="lg"
          className="w-full"
          onClick={() => void authClient.signOut().then(() => forgetSession(queryClient))}
        >
          Sign out
        </Button>
      </AuthFrame>
    );
  }

  async function joinSignedIn() {
    setBusy(true);
    setError(null);
    try {
      await accept({ token });
      forgetSession(queryClient);
      await navigate({ to: "/", reloadDocument: true });
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // From the form, not React state, so what was typed while the page was loading counts too.
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "");
    const password = String(form.get("password") ?? "");
    setBusy(true);
    setError(null);
    // The token rides along with the sign-up; the server refuses the account without it (see convex/auth.ts).
    const { error: failed } = await authClient.signUp.email({
      email,
      password,
      name: name.trim(),
      inviteToken: token,
    } as Parameters<typeof authClient.signUp.email>[0]);
    setBusy(false);
    if (failed) {
      setError(
        failed.code === "PASSWORD_TOO_SHORT"
          ? "Use 8 characters or more."
          : failed.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" || failed.code === "USER_ALREADY_EXISTS"
            ? "You already have an account. Sign in, and you can join the team from there."
            : failed.code === "INVITE_REQUIRED"
              ? "This invite can't be used any more. Ask for a new one."
              : (failed.message ?? "That didn't work. Try again."),
      );
      return;
    }
    forgetSession(queryClient);
    await navigate({ to: "/add-passkey" });
  }

  return (
    <AuthFrame
      title={`Join ${invite.teamName}`}
      subtitle={
        invite.inviterName
          ? invite.role === "guest"
            ? `${firstName(invite.inviterName)} shared work with you. Create your account to see it and leave comments.`
            : `${firstName(invite.inviterName)} invited you as ${roleName[invite.role]}. Create your account to open the team's files.`
          : `You're joining as ${roleName[invite.role]}. Create your account to open the team's files.`
      }
      narrow
      footer={`${invite.inviterName ? `Invite from ${invite.inviterName}` : "Setup link"}, ${expiresIn(invite.expiresAt)}.`}
    >
      <form method="post" onSubmit={submit} className="flex w-full flex-col gap-6">
        <div className="flex w-full flex-col gap-3.5">
          <Field label="Your name" htmlFor="name">
            <Input id="name" name="name" required autoFocus autoComplete="name" maxLength={80} />
          </Field>
          <Field label="Email" htmlFor="email">
            <Input id="email" type="email" value={email} readOnly autoComplete="username" />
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
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy || !hydrated}>
          {busy ? "Creating your account" : "Create account"}
        </Button>
      </form>
    </AuthFrame>
  );
}
