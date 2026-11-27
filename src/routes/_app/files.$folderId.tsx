import { createFileRoute } from "@tanstack/react-router";
import { FileBrowser } from "~/components/files/file-browser";
import { prefetchLive, readsTeamFiles } from "~/lib/prefetch";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";

export const Route = createFileRoute("/_app/files/$folderId")({
  // Hovering a folder or a project loads what it holds, not just the page's code.
  loader: ({ context, params }) => {
    if (!readsTeamFiles(context.me)) return;
    return Promise.all([
      prefetchLive(context.queryClient, api.folders.all, {}),
      prefetchLive(context.queryClient, api.files.inFolder, { folderId: params.folderId as Id<"folders"> }),
    ]);
  },
  component: Folder,
});

function Folder() {
  const { folderId } = Route.useParams();
  return <FileBrowser key={folderId} folderId={folderId as Id<"folders">} />;
}
