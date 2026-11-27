/** Whether an error is the server or the network being briefly away, which a retry usually gets past. */
export function isTransient(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /ServiceUnavailable|temporarily unavailable|Failed to fetch|NetworkError|Load failed|ECONNRESET/i.test(text);
}
