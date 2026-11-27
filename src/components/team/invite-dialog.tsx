import { Button, cn, Modal, Select, useToast } from "@straye/ui";
import { useAction } from "convex/react";
import { type ClipboardEvent, type FormEvent, type KeyboardEvent, useState } from "react";
import { errorMessage } from "~/lib/format";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";

export type Role = "admin" | "editor" | "viewer" | "guest";
/** The roles someone is invited or changed to here. Guests are made by sharing a project or file with them. */
export type MemberRole = Exclude<Role, "guest">;

export const ROLE_LABEL: Record<Role, string> = { admin: "Admin", editor: "Editor", viewer: "Viewer", guest: "Guest" };
export const ROLE_OPTIONS = (["admin", "editor", "viewer"] as const).map((value) => ({
  value,
  label: ROLE_LABEL[value],
}));
export const ROLE_HELP: Record<Role, string> = {
  admin: "Admins can also manage members, invites, access keys and team settings.",
  editor: "Editors can create and edit every team file.",
  viewer: "Viewers can open every team file but not change it.",
  guest: "Guests see only the projects and files shared with them, and can comment there.",
};

const looksLikeEmail = (value: string) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value);

/**
 * Invite members (06 Dialogs and menus): addresses become chips as you type a comma, space or Enter, or paste a
 * list. When an email doesn't go out, because email isn't set up here or the send failed, the links are copied
 * instead, so an invite always gets out, and the toast says which of the two happened.
 */
export function InviteDialog({
  open,
  onOpenChange,
  teamId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Another workspace to invite to, for a controller managing a client organisation. Absent: the current one. */
  teamId?: Id<"teams">;
}) {
  const invite = useAction(api.invites.create);
  const notify = useToast();
  const [emails, setEmails] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [role, setRole] = useState<MemberRole>("editor");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function reset() {
    setEmails([]);
    setDraft("");
    setError(null);
    setRole("editor");
  }

  function add(text: string) {
    const parts = text
      .split(/[\s,;]+/)
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean);
    if (parts.length === 0) return;
    setEmails((current) => [...new Set([...current, ...parts])]);
    setDraft("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (["Enter", ",", " ", ";"].includes(event.key) && draft.trim()) {
      event.preventDefault();
      add(draft);
    } else if (event.key === "Backspace" && !draft && emails.length > 0) {
      setEmails((current) => current.slice(0, -1));
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData("text");
    if (/[\s,;]/.test(text)) {
      event.preventDefault();
      add(text);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const all = [...new Set([...emails, ...draft.split(/[\s,;]+/).map((part) => part.trim().toLowerCase())])].filter(
      Boolean,
    );
    const bad = all.filter((email) => !looksLikeEmail(email));
    if (all.length === 0) return setError("Add at least one email address.");
    if (bad.length > 0) return setError(`Check ${bad.join(", ")}. That doesn't look like an email address.`);
    setBusy(true);
    setError(null);
    try {
      const outcomes = await invite({ emails: all, role, ...(teamId ? { teamId } : {}) });
      const members = outcomes.filter((o) => o.result === "already_member").map((o) => o.email);
      const unsent = outcomes.filter((o) => o.result === "not_sent" && o.link);
      const links = unsent.map((o) => o.link);
      const failed = unsent.filter((o) => o.why === "failed").map((o) => o.email);
      const sent = outcomes.filter((o) => o.result === "sent").length;
      if (links.length > 0) {
        await navigator.clipboard.writeText(links.join("\n")).catch(() => {});
        if (failed.length > 0) {
          notify(
            links.length === 1
              ? `Couldn't email ${failed.join(", ")}, the invite link was copied instead`
              : `Couldn't email ${failed.join(", ")}, the ${links.length} invite links were copied instead`,
            { tone: "error" },
          );
        } else {
          notify(
            links.length === 1
              ? "Email isn't set up here, so the invite link was copied."
              : `Email isn't set up here, so ${links.length} invite links were copied.`,
          );
        }
      } else if (sent > 0) {
        notify(sent === 1 ? "Invite sent" : `${sent} invites sent`);
      }
      if (members.length > 0 && sent + links.length === 0) {
        setError(`${members.join(", ")} ${members.length === 1 ? "is" : "are"} already on the team.`);
        return;
      }
      reset();
      onOpenChange(false);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const count = emails.length + (draft.trim() ? 1 : 0);

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      title="Invite members"
      description="Add email addresses, separated by commas."
      onSubmit={submit}
      actions={
        <Button type="submit" variant="primary" disabled={busy || count === 0}>
          {count > 1 ? "Send invites" : "Send invite"}
        </Button>
      }
    >
      <div className="flex flex-col gap-2">
        <div className="flex gap-2 max-sm:flex-col">
          <label
            className={cn(
              "flex min-h-10 flex-1 cursor-text flex-wrap items-center gap-1.5 rounded-control bg-card px-2 py-1.5 shadow-field transition-shadow duration-150 focus-within:shadow-focus",
              error && "shadow-error",
            )}
          >
            {emails.map((email) => (
              <span
                key={email}
                className={cn(
                  "flex h-[26px] items-center gap-1 rounded-[7px] bg-tray pr-1 pl-2 text-[13px] leading-4 tracking-normal",
                  !looksLikeEmail(email) && "text-danger-text",
                )}
              >
                {email}
                <button
                  type="button"
                  aria-label={`Remove ${email}`}
                  onClick={() => setEmails((current) => current.filter((item) => item !== email))}
                  className="grid size-4 cursor-pointer place-items-center rounded-[4px] text-text-2 hover:text-text"
                >
                  <svg width="9" height="9" viewBox="0 0 24 24" fill="none" aria-hidden>
                    <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
                  </svg>
                </button>
              </span>
            ))}
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              onBlur={() => draft.trim() && add(draft)}
              aria-label="Email addresses"
              placeholder={emails.length === 0 ? "coworker@example.com" : ""}
              className="h-[26px] min-w-[140px] flex-1 bg-transparent px-1 text-sm leading-[18px] tracking-ui outline-none placeholder:text-text-fade"
            />
          </label>
          <Select
            label="Role"
            value={role}
            onChange={setRole}
            options={ROLE_OPTIONS}
            className="w-[104px] max-sm:w-full"
          />
        </div>
        {error ? (
          <p role="alert" className="text-[12.5px] leading-[18px] tracking-[-0.01em] text-danger-text">
            {error}
          </p>
        ) : (
          <p className="text-[12.5px] leading-[18px] tracking-[-0.01em] text-text-2">
            {ROLE_HELP[role]} Invites expire in 7 days.
          </p>
        )}
      </div>
    </Modal>
  );
}
