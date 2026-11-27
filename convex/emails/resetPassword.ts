import { escapeHtml } from "../lib/text";
import { button, colors, divider, type Email, font, header, layout } from "./layout";

export function resetPasswordEmail({ url }: { url: string }): Email {
  const subject = "Reset your Straye password";
  const line = "Use this link to choose a new password. It works once and expires in 1 hour.";
  const rows = [
    header("Canvas"),
    `<tr><td class="t1" style="padding-bottom:16px;font-family:${font};font-size:26px;line-height:30px;font-weight:600;letter-spacing:-0.01em;color:${colors.text};">Reset your password</td></tr>`,
    `<tr><td class="t1" style="padding-bottom:22px;font-family:${font};font-size:16px;line-height:25px;color:${colors.text};">${line}</td></tr>`,
    `<tr><td>${button("Choose a new password", url)}</td></tr>`,
    divider(),
    `<tr><td class="t2" style="font-family:${font};font-size:13px;line-height:20px;color:${colors.text2};">Didn't ask for this? Ignore it. Your password stays the same.<br>Link not working? Paste this into your browser:<br><span style="word-break:break-all;">${escapeHtml(url)}</span></td></tr>`,
  ].join("\n");

  return {
    subject,
    html: layout({ title: subject, preheader: line, rows }),
    text: [subject, "", line, "", url, "", "Didn't ask for this? Ignore it."].join("\n"),
  };
}
