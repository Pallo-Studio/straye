import { Avatar, cn, initials, Tooltip } from "@straye/ui";
import { AgentMark, AgentSpark } from "~/components/agent-mark";
import type { PresenceUser } from "~/lib/sync/presence-wire";
import { type Participant, usePresence, usePresenceValue } from "../presence";

// Who is in the file (board 5F4-0, the top bar's presence group): your own avatar, then everyone else, people
// before agents, overlapping by 6 px. Agents sharing a name (several sessions of one agent) are one avatar with a
// count. Click someone to follow their page and viewport; click again, pan, zoom or press Esc to stop.

const EMPTY: Participant[] = [];

/** One avatar: a person, or every agent of one name, the first of them followed on click. */
type Face = { participant: Participant; clientIds: number[] };

export function facesOf(participants: readonly Participant[]): Face[] {
  const faces: Face[] = [];
  const agents = new Map<string, Face>();
  for (const participant of participants) {
    const name = participant.user.kind === "agent" ? participant.user.name : null;
    const same = name === null ? undefined : agents.get(name);
    if (same) {
      same.clientIds.push(participant.clientId);
      continue;
    }
    const face = { participant, clientIds: [participant.clientId] };
    faces.push(face);
    if (name !== null) agents.set(name, face);
  }
  return faces;
}

export function PresenceAvatars({
  me,
  shown: max = 5,
}: {
  me: { name: string; avatarUrl: string | null };
  /** How many others show before the rest fold into a count. */
  shown?: number;
}) {
  const presence = usePresence();
  const participants = usePresenceValue((value) => value.participants, EMPTY);
  const following = usePresenceValue((value) => value.following, null);
  const faces = facesOf(participants);
  const shown = faces.slice(0, max);
  const extra = faces.slice(max).reduce((sum, face) => sum + face.clientIds.length, 0);

  return (
    <div className="flex min-w-0 items-center" role="group" aria-label="Active in file">
      <Avatar name={me.name} src={me.avatarUrl} size={24} ring />
      {shown.map(({ participant, clientIds }) => {
        const active = following !== null && clientIds.includes(following);
        const sessions = clientIds.length;
        const label = active
          ? `Following ${participant.user.name}. Press Esc to stop.`
          : participant.user.kind === "agent"
            ? sessions > 1
              ? `${participant.user.name}, ${sessions} agent sessions. Click to follow one.`
              : `${participant.user.name}, an agent. Click to follow.`
            : participant.user.guest
              ? `${participant.user.name}, a guest. Click to follow.`
              : `${participant.user.name}. Click to follow.`;
        return (
          <Tooltip key={participant.user.id} label={label}>
            <button
              type="button"
              aria-label={label}
              aria-pressed={active}
              onClick={() => presence?.follow(active ? null : participant.clientId)}
              className="relative -ml-1.5 shrink-0 rounded-full"
              style={
                active ? { boxShadow: `0 0 0 2px var(--color-card), 0 0 0 3.5px ${participant.user.color}` } : undefined
              }
            >
              <PersonAvatar user={participant.user} size={24} />
              {sessions > 1 && (
                <span
                  className="absolute -right-1 -bottom-1 grid h-3.5 min-w-3.5 place-items-center rounded-full px-[3px] text-[9px] leading-none font-semibold text-white tabular-nums shadow-[0_0_0_1.5px_var(--color-card)]"
                  style={{ background: participant.user.color }}
                  aria-hidden
                >
                  {sessions}
                </span>
              )}
            </button>
          </Tooltip>
        );
      })}
      {extra > 0 && (
        <span className="-ml-1.5 grid size-6 shrink-0 place-items-center rounded-full bg-tray text-[10px] font-semibold text-text-2 shadow-[0_0_0_2px_var(--color-card)]">
          +{extra}
        </span>
      )}
    </div>
  );
}

/** Someone in the file: their portrait, initials in their colour, or the agent mark for agents. */
export function PersonAvatar({ user, size }: { user: PresenceUser; size: number }) {
  if (user.kind === "agent") {
    return <AgentMark size={size} color={user.color} className="shadow-[0_0_0_2px_var(--color-card)]" />;
  }
  if (user.avatarUrl) return <Avatar name={user.name} src={user.avatarUrl} size={size} ring />;
  return (
    <span
      className="grid shrink-0 place-items-center rounded-full leading-none font-semibold text-white shadow-[0_0_0_2px_var(--color-card)]"
      style={{ width: size, height: size, background: user.color, fontSize: Math.max(9, Math.round(size * 0.4)) }}
    >
      {initials(user.name)}
    </span>
  );
}

export const SparkIcon = AgentSpark;

/** A frame round the canvas in the colour of whoever is being followed, with a way out. */
export function FollowFrame() {
  const presence = usePresence();
  const following = usePresenceValue((value) => value.following, null);
  const participant = usePresenceValue(
    (value) => value.participants.find((candidate) => candidate.clientId === value.following) ?? null,
    null,
  );
  if (following === null || !participant) return null;
  const color = participant.user.color;
  return (
    <div className="pointer-events-none absolute inset-0 z-10" style={{ boxShadow: `inset 0 0 0 2px ${color}` }}>
      <div className="absolute top-0 left-1/2 -translate-x-1/2">
        <button
          type="button"
          onClick={() => presence?.follow(null)}
          className={cn(
            "pointer-events-auto rounded-b-[7px] px-2.5 py-1 text-[11.5px] leading-4 font-semibold whitespace-nowrap text-white",
          )}
          style={{ background: color }}
        >
          Following {participant.user.name} · Esc to stop
        </button>
      </div>
    </div>
  );
}
