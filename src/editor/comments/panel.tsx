import { Menu } from "@base-ui/react/menu";
import { cn } from "@straye/ui";
import { useMemo, useState } from "react";
import { Tag } from "~/components/tag";
import { useCollab, useCollabView } from "../collab";
import { ChevronDown, CloseIcon, SearchIcon } from "../icons";
import { useEditor, usePages, useView } from "../store";
import { CommentIcon } from "./icons";
import { openThread, type Thread, useThreads } from "./layer";
import { CommentBody, useMembers } from "./mention-input";
import { PersonFace, placeName } from "./thread";
import { shortAgo } from "./time";

// The comments panel (03 Editor, 82J-0): 300 px in place of the inspector. Filter by author and page, sort, search,
// then one card per thread; resolved threads hide behind "Show N resolved". Clicking a card goes to its pin.

type Sort = "newest" | "oldest" | "page";

const SORT_LABEL: Record<Sort, string> = { newest: "Newest", oldest: "Oldest", page: "By page" };

const rowClass =
  "flex h-7 cursor-default items-center gap-2 rounded-[8px] px-2 text-[12.5px] leading-4 text-text outline-none select-none data-[highlighted]:bg-tray";

export function CommentsPanel() {
  const store = useEditor();
  const collab = useCollab();
  const threads = useThreads();
  const members = useMembers();
  const pages = usePages();
  const currentPage = useView((view) => view.pageId);
  const { thread: open, showResolved } = useCollabView((view) => view);
  const [author, setAuthor] = useState<string | null>(null);
  const [pageFilter, setPageFilter] = useState<"any" | "current">("any");
  const [sort, setSort] = useState<Sort>("newest");
  const [search, setSearch] = useState("");

  const authors = useMemo(() => {
    const seen = new Map<string, string>();
    for (const thread of threads) {
      for (const userId of thread.participants) {
        const member = members.find((candidate) => candidate.userId === userId);
        seen.set(userId, member?.name ?? (userId === thread.author.userId ? thread.author.name : "Someone"));
      }
    }
    return Array.from(seen, ([userId, name]) => ({ userId, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [threads, members]);

  const pageIndex = new Map(pages.map((page, index) => [page.id, index]));
  const matching = threads
    .filter((thread) => !author || thread.participants.includes(author))
    .filter((thread) => pageFilter === "any" || thread.pageId === currentPage)
    .filter((thread) => !search.trim() || thread.body.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) =>
      sort === "oldest"
        ? a.createdAt - b.createdAt
        : sort === "page"
          ? (pageIndex.get(a.pageId) ?? 99) - (pageIndex.get(b.pageId) ?? 99) || b.lastActivityAt - a.lastActivityAt
          : b.lastActivityAt - a.lastActivityAt,
    );
  const unresolved = matching.filter((thread) => !thread.resolved);
  const resolved = matching.filter((thread) => thread.resolved);
  const shown = showResolved ? [...unresolved, ...resolved] : unresolved;

  return (
    <aside
      aria-label="Comments"
      className="flex h-full w-[300px] shrink-0 flex-col bg-card shadow-[inset_1px_0_0_var(--color-border)] max-md:fixed max-md:inset-0 max-md:z-40 max-md:w-full"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 pr-2.5 pl-4 shadow-[inset_0_-1px_0_var(--color-border)]">
        <h2 className="flex-1 text-[13px] leading-4 font-semibold text-text">Comments</h2>
        <Menu.Root>
          <Menu.Trigger aria-label="Filter comments by author" className={chipClass}>
            <span className="max-w-[80px] truncate">
              {author ? (authors.find((person) => person.userId === author)?.name ?? "Someone") : "Anyone"}
            </span>
            <ChevronDown size={10} />
          </Menu.Trigger>
          <Popup>
            <Menu.RadioGroup value={author ?? ""} onValueChange={(value) => setAuthor((value as string) || null)}>
              <Menu.RadioItem value="" className={rowClass}>
                Anyone
              </Menu.RadioItem>
              {authors.map((person) => (
                <Menu.RadioItem key={person.userId} value={person.userId} className={rowClass}>
                  <span className="truncate">{person.name}</span>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Popup>
        </Menu.Root>
        <Menu.Root>
          <Menu.Trigger aria-label="Sort and filter comments" className={chipClass}>
            {SORT_LABEL[sort]}
            <ChevronDown size={10} />
          </Menu.Trigger>
          <Popup>
            <Menu.RadioGroup value={sort} onValueChange={(value) => setSort(value as Sort)}>
              {(Object.keys(SORT_LABEL) as Sort[]).map((value) => (
                <Menu.RadioItem key={value} value={value} className={rowClass}>
                  {value === "newest" ? "Newest first" : value === "oldest" ? "Oldest first" : "By page"}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
            <hr className="mx-2 my-1 h-px border-0 bg-border" />
            <Menu.RadioGroup value={pageFilter} onValueChange={(value) => setPageFilter(value as "any" | "current")}>
              <Menu.RadioItem value="any" className={rowClass}>
                Any page
              </Menu.RadioItem>
              <Menu.RadioItem value="current" className={rowClass}>
                This page
              </Menu.RadioItem>
            </Menu.RadioGroup>
          </Popup>
        </Menu.Root>
        <button
          type="button"
          aria-label="Close comments"
          onClick={() => collab.set({ panel: "inspector" })}
          className="flex size-6 items-center justify-center rounded-[6px] text-text-2 hover:bg-hover hover:text-text"
        >
          <CloseIcon size={12} stroke={1.8} />
        </button>
      </div>
      <label className="flex h-9 shrink-0 items-center gap-2 px-4 text-text-fade shadow-[inset_0_-1px_0_var(--color-border)]">
        <SearchIcon size={13} />
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape") setSearch("");
          }}
          placeholder="Search comments"
          aria-label="Search comments"
          className="min-w-0 flex-1 bg-transparent text-[12.5px] leading-4 text-text outline-none placeholder:text-text-fade"
        />
        {search && (
          <button type="button" aria-label="Clear comment search" onClick={() => setSearch("")}>
            <CloseIcon size={10} />
          </button>
        )}
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {shown.length === 0 && (
          <p className="px-4 py-5 text-[12.5px] leading-[18px] text-text-2">
            {threads.length === 0
              ? "No comments yet. Press C and click anywhere on the canvas to leave one."
              : "No comments match."}
          </p>
        )}
        {shown.map((thread) => (
          <ThreadCardRow
            key={thread._id}
            thread={thread}
            active={thread._id === open}
            place={placeName(store, thread)}
            members={members}
            onOpen={() => {
              openThread(collab, store, thread, true);
              // On a small screen the panel covers the canvas: get out of the way of the pin.
              if (window.matchMedia("(max-width: 767px)").matches) collab.set({ panel: "inspector" });
            }}
          />
        ))}
      </div>
      {resolved.length > 0 && (
        <button
          type="button"
          onClick={() => collab.set({ showResolved: !showResolved })}
          className="h-11 shrink-0 text-[12.5px] leading-4 text-text-2 shadow-[inset_0_1px_0_var(--color-border)] hover:text-text"
        >
          {showResolved ? "Hide resolved" : `Show ${resolved.length} resolved`}
        </button>
      )}
    </aside>
  );
}

const chipClass =
  "flex h-7 items-center gap-1 rounded-sm bg-tray px-2 text-xs leading-4 text-text-2 outline-none hover:text-text data-[popup-open]:text-text";

function Popup({ children }: { children: React.ReactNode }) {
  return (
    <Menu.Portal>
      <Menu.Positioner side="bottom" align="end" sideOffset={6} className="z-50 outline-none">
        <Menu.Popup className="max-h-[320px] min-w-[180px] overflow-y-auto rounded-[14px] bg-card p-[5px] shadow-popup outline-none">
          {children}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  );
}

function ThreadCardRow({
  thread,
  active,
  place,
  members,
  onOpen,
}: {
  thread: Thread;
  active: boolean;
  place: string;
  members: ReturnType<typeof useMembers>;
  onOpen: () => void;
}) {
  const replies = thread.replyCount === 1 ? "1 reply" : `${thread.replyCount} replies`;
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "flex w-full flex-col gap-1.5 px-4 py-3.5 text-left shadow-[inset_0_-1px_0_var(--color-border)] hover:bg-inset",
        active &&
          "bg-selected shadow-[inset_2px_0_0_var(--color-accent),inset_0_-1px_0_var(--color-border)] hover:bg-selected",
        thread.resolved && "opacity-60",
      )}
    >
      <span className="flex items-center gap-2">
        <PersonFace person={thread.author} size={22} />
        {/* The badge sits by the name; the name alone gives way when the row is tight. */}
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="min-w-0 truncate text-[12.5px] leading-4 font-semibold text-text">{thread.author.name}</span>
          {thread.author.guest && <Tag>Guest</Tag>}
        </span>
        {thread.unread && <span className="size-1.5 shrink-0 rounded-full bg-accent" title="Unread" />}
        <span className="shrink-0 text-xs leading-4 text-text-fade">{shortAgo(thread.createdAt)}</span>
      </span>
      <span
        className={cn(
          "line-clamp-3 text-[12.5px] leading-[18px] break-words text-body",
          thread.unread && "font-medium text-text",
        )}
      >
        <CommentBody body={thread.body} mentions={[]} members={members} />
      </span>
      <span className="truncate text-xs leading-4 text-text-2">
        {place}
        {thread.replyCount > 0 ? ` · ${replies}` : ""}
        {thread.resolved ? " · Resolved" : ""}
      </span>
    </button>
  );
}

/** In the inspector's top bar: opens the comments panel, with a dot while something is unread. */
export function CommentsButton() {
  const collab = useCollab();
  const threads = useThreads();
  if (!collab.member) return null;
  const unread = threads.some((thread) => thread.unread && !thread.resolved);
  return (
    <button
      type="button"
      aria-label={unread ? "Comments, unread" : "Comments"}
      title="Comments"
      onClick={() => collab.togglePanel("comments")}
      className="relative flex size-7 items-center justify-center rounded-[8px] text-text-2 hover:bg-tray hover:text-text"
    >
      <CommentIcon size={15} />
      {unread && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-accent ring-2 ring-card" />}
    </button>
  );
}
