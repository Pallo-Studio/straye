import { escapeHtml } from "../lib/text";
import { button, colors, divider, type Email, font, header, layout, quote } from "./layout";

export type MentionItem = { authorName: string; fileName: string; body: string; url: string };

/** One email for every mention of one person in a short window: each comment quoted, with a link to its thread. */
export function mentionEmail(items: MentionItem[]): Email {
  const [first] = items;
  if (!first) throw new Error("mentionEmail needs at least one mention.");
  const files = Array.from(new Set(items.map((item) => item.fileName)));
  const subject =
    items.length === 1
      ? `${first.authorName} mentioned you in ${first.fileName}`
      : `${items.length} new mentions in ${files.length === 1 ? first.fileName : `${files.length} files`}`;
  const line =
    items.length === 1
      ? `${first.authorName} mentioned you in a comment on ${first.fileName}.`
      : `You were mentioned in ${items.length} comments on Straye.`;
  const rows = [
    header("Canvas"),
    `<tr><td class="t1" style="padding-bottom:16px;font-family:${font};font-size:26px;line-height:30px;font-weight:600;letter-spacing:-0.01em;color:${colors.text};">${escapeHtml(subject)}</td></tr>`,
    `<tr><td class="t1" style="padding-bottom:22px;font-family:${font};font-size:16px;line-height:25px;color:${colors.text};">${escapeHtml(line)}</td></tr>`,
    ...items.flatMap((item, index) => [
      quote(`${item.authorName} on ${item.fileName}`, escapeHtml(item.body).replace(/\n/g, "<br>")),
      `<tr><td style="padding:${index === 0 && items.length === 1 ? "20px 0 0" : "10px 0 18px"};">${
        items.length === 1
          ? button("Open the comment", item.url)
          : `<a class="link" href="${escapeHtml(item.url)}" style="font-family:${font};font-size:14px;font-weight:600;color:${colors.accentText};text-decoration:none;">Open the comment</a>`
      }</td></tr>`,
    ]),
    divider(),
    `<tr><td class="t2" style="font-family:${font};font-size:13px;line-height:20px;color:${colors.text2};">You get these when someone on your team @mentions you in a comment.</td></tr>`,
  ].join("\n");
  const text = [
    subject,
    "",
    ...items.flatMap((item) => [`${item.authorName} on ${item.fileName}:`, item.body, item.url, ""]),
  ].join("\n");
  return { subject, html: layout({ title: subject, preheader: line, rows }), text };
}
