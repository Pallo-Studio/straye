import { Button, Field, Modal, Select, useToast } from "@straye/ui";
import { useAction, useMutation } from "convex/react";
import { useState } from "react";
import { errorMessage } from "~/lib/format";
import { useQuery } from "~/lib/live";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { FileView } from "../../../convex/files";
import { useMe } from "../signed-in";
import { useSwitchWorkspace } from "../workspace-switcher";

// Move to organisation and Copy to organisation, for controller admins. A move hands the files to the other workspace
// with their comments, history, images and site; a copy leaves the originals and makes new files there, design
// and images included, without comments or history.

export type TransferMode = "move" | "copy";

export function TransferDialog({
  files,
  mode,
  onClose,
}: {
  files: FileView[];
  mode: TransferMode;
  onClose: () => void;
}) {
  const me = useMe();
  const destinations = useQuery(api.transfers.destinations, {});
  const move = useMutation(api.transfers.move);
  const copy = useMutation(api.transfers.copy);
  const discard = useMutation(api.transfers.discard);
  const mintPass = useAction(api.rooms.token);
  const switchTo = useSwitchWorkspace();
  const notify = useToast();
  const options = (destinations ?? [])
    .filter((workspace) => workspace.teamId !== me.team.id)
    .map((workspace) => ({ value: workspace.teamId, label: workspace.name }));
  const [picked, setPicked] = useState<Id<"teams"> | null>(null);
  const target = picked ?? options[0]?.value ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const one = files.length === 1;
  const what = one ? (files[0]?.name ?? "this file") : `${files.length} files`;

  /** Fills one copy from its original. Returns the original's name when its design didn't come across. */
  async function fill({ id, from }: { id: Id<"files">; from: Id<"files"> }): Promise<string | null> {
    const name = files.find((file) => file._id === from)?.name ?? "A file";
    try {
      const [source, made] = await Promise.all([mintPass({ fileId: from }), mintPass({ fileId: id })]);
      const response = await fetch(`/api/rooms/${id}/clone`, {
        method: "POST",
        headers: { Authorization: `Bearer ${made.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: source.token }),
      });
      return response.ok ? null : name;
    } catch {
      return name;
    }
  }

  async function submit() {
    if (!target) return;
    setBusy(true);
    setError(null);
    const fileIds = files.map((file) => file._id);
    try {
      if (mode === "move") {
        const done = await move({ fileIds, teamId: target });
        notify(
          `Moved ${one ? what : `${done.moved} files`} to ${done.teamName}`,
          done.member
            ? { action: { label: `Open ${done.teamName}`, onClick: () => void switchTo(target) } }
            : undefined,
        );
      } else {
        const done = await copy({ fileIds, teamId: target });
        // One at a time: each fill is a room loading a whole design, and several at once compete for nothing.
        const failed: { id: Id<"files">; name: string }[] = [];
        for (const made of done.copies) {
          const name = await fill(made);
          if (name) failed.push({ id: made.id, name });
        }
        // A copy whose design didn't come across is an empty file in the other organisation: take it away again.
        if (failed.length) await discard({ fileIds: failed.map((row) => row.id) }).catch(() => {});
        const copied = done.copies.length - failed.length;
        if (copied > 0) {
          notify(`Copied ${one ? what : `${copied} files`} to ${done.teamName}`, {
            action: { label: `Open ${done.teamName}`, onClick: () => void switchTo(target) },
          });
        }
        if (failed.length) {
          setError(
            `${failed.map((row) => row.name).join(", ")} couldn't be copied, so nothing was left behind in ${done.teamName}. Try again.`,
          );
          return;
        }
      }
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const verb = mode === "move" ? "Move" : "Copy";
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${verb} ${what} to another organisation`}
      description={
        mode === "move"
          ? `It leaves ${me.team.name} with its comments, version history, images and site, and lands at the top of the other organisation's Files.`
          : `The ${one ? "original stays" : "originals stay"} here. The ${one ? "copy gets" : "copies get"} the design and images, but not comments or history.`
      }
      width={460}
      onSubmit={() => void submit()}
      actions={
        <Button type="submit" variant="primary" disabled={busy || !target}>
          {busy ? (mode === "move" ? "Moving" : "Copying") : verb}
        </Button>
      }
    >
      {destinations !== undefined && options.length === 0 ? (
        <p className="text-[13px] leading-[18px] text-text-2">
          There's no other organisation yet. Make one from Settings, Organisations.
        </p>
      ) : (
        <Field
          label="Organisation"
          hint={
            mode === "move"
              ? `Fonts uploaded to ${me.team.name} don't come along, and people who aren't in the other organisation lose access.`
              : `Fonts uploaded to ${me.team.name} don't come along. You join the other organisation as staff if you aren't in it yet.`
          }
          error={error}
        >
          <Select
            label="Organisation"
            value={target ?? ""}
            options={options.length ? options : [{ value: "", label: "Loading" }]}
            onChange={(value) => setPicked(value as Id<"teams">)}
            className="w-full"
          />
        </Field>
      )}
    </Modal>
  );
}
