// Anything a person typed (names, emails, team names) is escaped before it becomes email markup.

const htmlEscapes: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => htmlEscapes[char] ?? char);
}

/** "tamsin@straye.dev" -> "Tamsin", used when an account has no display name yet. */
export function nameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? email;
  const first = local.split(/[._-]/)[0] ?? local;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name.trim();
}

const address = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isEmail(value: string): boolean {
  return address.test(value.trim());
}

/** Collapses whitespace and caps the length, for names people type into the dashboard. */
export function cleanName(value: string, max = 120): string {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}
