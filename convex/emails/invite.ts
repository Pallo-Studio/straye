import { escapeHtml } from "../lib/text";
import { button, colors, divider, type Email, font, header, layout } from "./layout";

const roleLabel = { admin: "an Admin", editor: "an Editor", viewer: "a Viewer", guest: "a Guest" } as const;

/** The invite to join a team. The link carries the only copy of the token; Convex stores its hash. */
export function inviteEmail({
  url,
  teamName,
  inviterName,
  role,
}: {
  url: string;
  teamName: string;
  inviterName: string | null;
  role: keyof typeof roleLabel;
}): Email {
  const who = inviterName ?? "The Straye team";
  const subject = `Join ${teamName} on Straye`;
  const line =
    role === "guest"
      ? `${who} invited you to review work from ${teamName}. Create your account to see what they shared with you and leave comments. The link expires in 7 days.`
      : `${who} invited you to ${teamName} as ${roleLabel[role]}. Create your account to open the team's files. The link expires in 7 days.`;
  const rows = [
    header("Canvas"),
    `<tr><td class="t1" style="padding-bottom:16px;font-family:${font};font-size:26px;line-height:30px;font-weight:600;letter-spacing:-0.01em;color:${colors.text};">${escapeHtml(subject)}</td></tr>`,
    `<tr><td class="t1" style="padding-bottom:22px;font-family:${font};font-size:16px;line-height:25px;color:${colors.text};">${escapeHtml(line)}</td></tr>`,
    `<tr><td>${button("Accept invite", url)}</td></tr>`,
    divider(),
    `<tr><td class="t2" style="font-family:${font};font-size:13px;line-height:20px;color:${colors.text2};">Not expecting this? Ignore it. Nothing happens unless the link is opened.<br>Link not working? Paste this into your browser:<br><span style="word-break:break-all;">${escapeHtml(url)}</span></td></tr>`,
  ].join("\n");

  return {
    subject,
    html: layout({ title: subject, preheader: line, rows }),
    text: [subject, "", line, "", url, "", "Not expecting this? Ignore it."].join("\n"),
  };
}
