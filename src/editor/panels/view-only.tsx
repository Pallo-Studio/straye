import { useState } from "react";
import { CloseIcon } from "../icons";

// View-only mode's banner: viewers learn why nothing moves, and how to get edit access. Visitors
// on a shared link learn they can sign in. Dismissed for the rest of the visit.

export function ViewOnlyBanner({ member, guest = false }: { member: boolean; guest?: boolean }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  // Guests are reviewers: commenting is the point, editing isn't on offer.
  const hint = guest
    ? "Press C and click anywhere to leave a comment."
    : member
      ? "To edit, ask an admin to make you an editor."
      : "Sign in with a team account to comment.";
  return (
    <div
      role="status"
      className="pointer-events-auto flex max-w-[calc(100%-24px)] items-center gap-2.5 rounded-md bg-card py-2 pr-2 pl-3.5 text-[13px] leading-[18px] tracking-ui text-text shadow-popup"
    >
      <span className="min-w-0">
        <span className="font-semibold">You can only view this file.</span> <span className="text-text-2">{hint}</span>
      </span>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => setHidden(true)}
        className="flex size-6 shrink-0 items-center justify-center rounded-[6px] text-text-2 hover:bg-hover hover:text-text"
      >
        <CloseIcon size={11} />
      </button>
    </div>
  );
}
