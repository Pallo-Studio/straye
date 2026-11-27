// A person's portrait for an avatar. Accounts have no uploaded portraits yet, so everyone gets initials; this is
// the one place a portrait source would plug in.
export function portraitFor(_email: string | null | undefined): string | null {
  return null;
}
