import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useAction, useConvexAuth } from "convex/react";
import { ConvexQueryCacheProvider } from "convex-helpers/react/cache";
import { useCallback, useEffect, useMemo } from "react";
import { Editor } from "~/editor/editor";
import { isOpen, useRoom } from "~/editor/room";
import { useQuery } from "~/lib/live";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

// A file's share link. Team members are sent on to the editor. Anyone else sees the file read only when it is
// shared with anyone who has the link, signed out, as "Anonymous"; a team-only file asks them to sign in.

export const Route = createFileRoute("/f/$slug")({
  head: () => ({ meta: [{ title: "Straye" }] }),
  // The viewer is the editor, read only: a browser app.
  ssr: false,
  component: () => (
    // Cached queries, as under <SignedIn>: the editor's panels use them.
    <ConvexQueryCacheProvider>
      <SharedFile />
    </ConvexQueryCacheProvider>
  ),
});

function SharedFile() {
  const { slug } = Route.useParams();
  const navigate = useNavigate();
  const auth = useConvexAuth();
  const found = useQuery(api.sharing.resolve, auth.isLoading ? "skip" : { slug });

  useEffect(() => {
    if (!found) return;
    if (found.kind === "member")
      void navigate({ to: "/file/$fileId", params: { fileId: found.fileId }, replace: true });
    if (found.kind !== "private" || auth.isLoading || auth.isAuthenticated) return;
    // Just after signing in, the socket is still signed out for a moment and the link reads as private: give it the
    // time <SignedIn> gives a session to settle before sending the person back to sign-in.
    const settle = setTimeout(
      () => void navigate({ to: "/sign-in", search: { redirect: `/f/${slug}` }, replace: true }),
      1500,
    );
    return () => clearTimeout(settle);
  }, [found, auth.isLoading, auth.isAuthenticated, navigate, slug]);

  if (!found || found.kind === "member" || (found.kind === "private" && !auth.isAuthenticated)) {
    return <Message title="Opening file…" />;
  }
  if (found.kind === "missing") {
    return (
      <Message title="This link doesn't open anything" body="The file was deleted or archived, or the link is wrong." />
    );
  }
  if (found.kind === "private") {
    return (
      <Message
        title="This file is private"
        body="Only its team can open it. Ask someone on the team to share it with anyone who has the link."
      />
    );
  }
  return <PublicViewer slug={slug} fileId={found.fileId} name={found.name} />;
}

function PublicViewer({ slug, fileId, name }: { slug: string; fileId: Id<"files">; name: string }) {
  const navigate = useNavigate();
  const mint = useAction(api.sharing.publicToken);
  const publicPass = useCallback(() => mint({ slug }), [mint, slug]);
  const room = useRoom(fileId, publicPass);
  // One made-up id per tab; the room replaces it with the anonymous id in the pass.
  const me = useMemo(
    () => ({ id: `anon-${Math.random().toString(36).slice(2)}`, name: "Anonymous", avatarUrl: null }),
    [],
  );

  useEffect(() => {
    document.title = `${name} | Straye`;
  }, [name]);

  if (!isOpen(room)) {
    return (
      <Message
        title={room.refused ? "This file isn't shared any more" : "Opening file…"}
        body={room.refused ?? undefined}
      />
    );
  }
  return (
    <Editor
      room={room}
      fileId={fileId}
      fileName={<span className="min-w-0 flex-1 truncate text-[13px] leading-4 font-semibold">{name}</span>}
      readOnly
      member={false}
      shareSlug={slug}
      me={me}
      onBack={() => void navigate({ to: "/" })}
    />
  );
}

function Message({ title, body }: { title: string; body?: string }) {
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-canvas px-4 text-center text-text">
      <p className="text-[15px] leading-5 font-semibold">{title}</p>
      {body && <p className="max-w-xs text-sm leading-[1.45] tracking-normal text-text-2">{body}</p>}
      {body && (
        <Link to="/" className="text-sm font-semibold text-text hover:underline">
          Go to Straye
        </Link>
      )}
    </div>
  );
}
