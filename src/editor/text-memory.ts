// New text starts in the last type the person set ("last used style"): the family, weight
// and size they last gave a text layer, kept in this browser across files. Token values are left out, since the
// next file may not have the token.

export type TextType = { fontFamily?: string; fontWeight?: string; fontSize?: string };

const KEY = "straye.last-text-type";
const PROPS = ["fontFamily", "fontWeight", "fontSize"] as const;

/** The type props worth remembering from a text layer's styles. */
export function typeOf(styles: Record<string, unknown>): TextType {
  const out: TextType = {};
  for (const prop of PROPS) {
    const value = styles[prop];
    if (typeof value === "string" && value.trim() && !value.includes("var(")) out[prop] = value;
    else if (typeof value === "number") out[prop] = prop === "fontSize" ? `${value}px` : String(value);
  }
  return out;
}

/** The styles a new text layer starts with: the defaults, with the remembered type on top. */
export function newTextStyles(last: TextType): Record<string, string | number> {
  return { fontFamily: "Inter", fontSize: 16, fontWeight: 400, lineHeight: "normal", color: "#000000", ...last };
}

export function rememberTextType(styles: Record<string, unknown>) {
  const type = typeOf(styles);
  if (!Object.keys(type).length) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(type));
  } catch {
    // Private mode: new text starts in the defaults.
  }
}

export function lastTextType(): TextType {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? typeOf(JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
