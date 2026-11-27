import { assetOrigin } from "../lib/env";
import { escapeHtml } from "../lib/text";

// Email markup follows Straye's email design: 600 px single column,
// white card on #F5F5F5, tables and inline styles only, solid buttons (Outlook drops gradients and shadows),
// and Geist with Helvetica and Arial behind it because Gmail does not load web fonts.

export const font = "Geist, Helvetica, Arial, sans-serif";
export const colors = {
  ground: "#F5F5F5",
  card: "#FFFFFF",
  tray: "#F5F5F5",
  border: "#ECECEC",
  text: "#1D1D1D",
  text2: "#6B6B6B",
  accent: "#296FF0",
  accentText: "#2159C0",
} as const;

export type Email = { subject: string; html: string; text: string };

export function button(label: string, href: string, variant: "primary" | "secondary" = "primary"): string {
  const primary = variant === "primary";
  const bg = primary ? colors.accent : colors.card;
  const fg = primary ? "#FFFFFF" : colors.text;
  const border = primary ? colors.accent : "#D6D6D6";
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;"><tr>
<td class="${primary ? "btn-primary" : "btn-secondary"}" bgcolor="${bg}" style="background:${bg};border:1px solid ${border};border-radius:10px;mso-padding-alt:12px 20px;">
<a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 20px;font-family:${font};font-size:15px;line-height:20px;font-weight:600;color:${fg};text-decoration:none;border-radius:10px;">${escapeHtml(label)}</a>
</td></tr></table>`;
}

export function divider(): string {
  return `<tr><td style="padding:24px 0;"><div class="divider" style="height:1px;line-height:1px;font-size:1px;background:${colors.border};">&nbsp;</div></td></tr>`;
}

/** Wraps rows in the shared document: preheader, ground, 600 px card, dark-mode overrides. */
export function layout({ preheader, title, rows }: { preheader: string; title: string; rows: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(title)}</title>
<style>
  @media (max-width: 620px) {
    .card { border-radius: 0 !important; }
    .pad { padding: 28px 20px !important; }
  }
  @media (prefers-color-scheme: dark) {
    .ground { background: #111111 !important; }
    .card { background: #191919 !important; border-color: #2A2A2A !important; }
    .tray { background: #202020 !important; border-color: #2A2A2A !important; }
    .t1 { color: #EDEDED !important; }
    .t2 { color: #A1A1A1 !important; }
    .link { color: #7FA8F5 !important; }
    .divider { background: #2A2A2A !important; }
    .btn-secondary { background: #202020 !important; border-color: #3A3A3A !important; }
    .btn-secondary a { color: #EDEDED !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:${colors.ground};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(preheader)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" class="ground" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${colors.ground}" style="background:${colors.ground};">
<tr><td align="center" style="padding:32px 12px;">
<table role="presentation" class="card" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="${colors.card}" style="width:100%;max-width:600px;background:${colors.card};border:1px solid ${colors.border};border-radius:16px;">
<tr><td class="pad" style="padding:40px 48px;font-family:${font};color:${colors.text};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${rows}
</table>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

/** Straye mark plus wordmark, with an optional label on the right (e.g. "Leads"). */
export function header(label?: string): string {
  return `<tr><td style="padding-bottom:28px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="font-family:${font};"><img src="${escapeHtml(assetOrigin())}/email/straye-mark.png" width="20" height="20" alt="Straye" style="display:inline-block;vertical-align:middle;border:0;"><span class="t1" style="vertical-align:middle;padding-left:8px;font-size:16px;font-weight:600;color:${colors.text};">Straye</span></td>
${label ? `<td align="right" class="t2" style="font-family:${font};font-size:13px;color:${colors.text2};">${escapeHtml(label)}</td>` : ""}
</tr></table>
</td></tr>`;
}

/** The quoted message block, used by both emails. `bodyHtml` must already be escaped. */
export function quote(label: string, bodyHtml: string): string {
  return `<tr><td>
<table role="presentation" class="tray" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${colors.tray}" style="background:${colors.tray};border:1px solid ${colors.border};border-radius:12px;">
<tr><td style="padding:18px 20px;font-family:${font};">
<div class="t2" style="font-size:13px;line-height:18px;color:${colors.text2};padding-bottom:6px;">${escapeHtml(label)}</div>
<div class="t1" style="font-size:15px;line-height:22px;color:${colors.text};">${bodyHtml}</div>
</td></tr></table>
</td></tr>`;
}
