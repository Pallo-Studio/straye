import { Button } from "@straye/ui";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { type ReactNode, useEffect, useState } from "react";
import { AuthFrame, FormError } from "~/components/auth-frame";
import { authClient } from "~/lib/auth-client";
import { useConvexAuth } from "~/lib/convex-auth";
import { pendingOAuthQuery } from "~/lib/oauth-query";
import { loadSession } from "~/lib/session";
import { api } from "../../convex/_generated/api";

// The consent screen of "sign in with your Straye account" for MCP clients. Better Auth's OAuth provider sends the
// browser here after sign-in, with the client's signed authorize request in the query (see ~/lib/oauth-query.ts).
// Approving posts to <CONVEX_SITE_URL>/api/auth/oauth2/consent, which answers with the client's redirect URI and a code.

export const Route = createFileRoute("/oauth/consent")({
  // Kept whole: the signed request lives in the query, and the page reads it before the router rewrites it.
  validateSearch: (search: Record<string, unknown>) => search,
  loader: ({ context }) => loadSession(context.queryClient),
  head: () => ({ meta: [{ title: "Connect an agent | Straye" }] }),
  component: Consent,
});

const ROLE_LABEL = { admin: "Admin", editor: "Editor", viewer: "Viewer", guest: "Guest" } as const;

const CAN = {
  read: "Read every file on the team, and take screenshots and exports of them",
  write: "Create files, and change pages, layers, text and tokens as you",
  comments: "Read comments, and resolve or reopen threads",
  readComments: "Read comments",
} as const;

type Outcome = { redirect?: boolean; url?: string; redirect_uri?: string };

function Consent() {
  const me = Route.useLoaderData();
  const search = Route.useSearch();
  const clientId = typeof search.client_id === "string" ? search.client_id : null;
  const { isAuthenticated } = useConvexAuth();
  const info = useQuery(api.agentGrants.consentInfo, isAuthenticated && clientId && me?.team ? { clientId } : "skip");
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [request, setRequest] = useState<string | null | undefined>(undefined);
  useEffect(() => setRequest(pendingOAuthQuery()), []);

  // Signed out in between (the session ran out): sign in again with the same request, which comes back here.
  useEffect(() => {
    if (me === null && request) window.location.replace(`/sign-in?${request}`);
  }, [me, request]);

  async function answer(accept: boolean) {
    setBusy(accept ? "allow" : "deny");
    setError(null);
    const { data, error: failure } = await authClient.$fetch<Outcome>("/oauth2/consent", {
      method: "POST",
      body: { accept },
    });
    const url = data?.url ?? data?.redirect_uri;
    if (failure || !url) {
      setBusy(null);
      setError(
        failure?.message ??
          "This request has expired. Start connecting again from your agent, and approve it within ten minutes.",
      );
      return;
    }
    setDone(accept);
    window.location.assign(url);
  }

  if (request === null || !clientId)
    return (
      <Screen title="Nothing to approve" subtitle="This link isn't a sign-in request from an agent any more.">
        {null}
      </Screen>
    );
  if (me && !me.team)
    return (
      <Screen
        title="No team to connect to"
        subtitle="You're not on a Straye team, so there's nothing an agent could work on as you."
      >
        <Button variant="secondary" size="lg" className="w-full" onClick={() => answer(false)} disabled={!!busy}>
          Cancel connecting
        </Button>
      </Screen>
    );
  if (info === null)
    return (
      <Screen title="Unknown agent" subtitle="Straye doesn't recognise the app asking. Start again from it.">
        {null}
      </Screen>
    );
  if (!info || !request) return <Screen title="Connect an agent" subtitle="Loading the request" />;

  const viewer = info.role === "viewer";
  const abilities = viewer ? [CAN.read, CAN.readComments] : [CAN.read, CAN.write, CAN.comments];

  if (done)
    return (
      <Screen title={`${info.clientName} is connected`} subtitle="You can close this tab and go back to your agent.">
        {null}
      </Screen>
    );

  return (
    <Screen
      title={`Connect ${info.clientName}`}
      subtitle={
        <>
          It wants to use Straye as you, on <span className="font-semibold text-text">{info.teamName}</span>.
        </>
      }
    >
      <dl className="w-full rounded-[16px] bg-inset px-4 py-1 text-[13px] leading-[18px] shadow-inner">
        <Row term="Team">{info.teamName}</Row>
        <Row term="Your role">{ROLE_LABEL[info.role]}</Row>
        <Row term="Shows up as">{info.agentName}</Row>
        <Row term="Sends you back to">{info.redirectHosts.join(", ")}</Row>
      </dl>
      <div className="flex w-full flex-col gap-2 text-left">
        <p className="text-[13px] leading-[18px] font-semibold text-text">It will be able to</p>
        <ul className="flex flex-col gap-1.5 text-[13px] leading-[18px] text-text-2">
          {abilities.map((ability) => (
            <li key={ability} className="flex gap-2">
              <span aria-hidden className="mt-[7px] size-1 shrink-0 rounded-full bg-text-3" />
              {ability}
            </li>
          ))}
        </ul>
        <p className="text-[13px] leading-[18px] text-text-2">
          {viewer
            ? "It can't change anything, because you're a viewer. "
            : "Everything it does is credited to it in version history and comments. "}
          It always acts with your role as it is at the time, and you can disconnect it on the Agents page.
        </p>
      </div>
      <div className="flex w-full flex-col gap-2.5">
        <Button variant="primary" size="lg" className="w-full" onClick={() => answer(true)} disabled={!!busy}>
          {busy === "allow" ? "Connecting" : `Allow ${info.clientName}`}
        </Button>
        <Button variant="ghost" className="h-9 w-full rounded-[12px]" onClick={() => answer(false)} disabled={!!busy}>
          Cancel
        </Button>
        {error && <FormError>{error}</FormError>}
      </div>
    </Screen>
  );
}

function Screen({ title, subtitle, children }: { title: string; subtitle: ReactNode; children?: ReactNode }) {
  return (
    <AuthFrame title={title} subtitle={subtitle} narrow footer="Only people on your team can approve agents.">
      {children}
    </AuthFrame>
  );
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5 shadow-[inset_0_-1px_0_var(--color-border)] last:shadow-none">
      <dt className="shrink-0 text-text-2">{term}</dt>
      <dd className="min-w-0 truncate text-right font-semibold text-text">{children}</dd>
    </div>
  );
}
