const SCRIPT_SCHEMES = ["javascript", "vbscript", "data"] as const;

/**
 * Whether following a URL would run script: its scheme as a browser reads it, which is after dropping tabs and line
 * breaks anywhere in it and control characters and spaces before it ("java\tscript:" is javascript:), is one of
 * `schemes`.
 */
export function isScriptUrl(url: string, schemes: readonly string[] = SCRIPT_SCHEMES): boolean {
  let read = url.replace(/[\t\n\r]/g, "");
  let start = 0;
  while (start < read.length && read.charCodeAt(start) <= 0x20) start++;
  read = read.slice(start);
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(read)?.[1]?.toLowerCase();
  return !!scheme && schemes.includes(scheme);
}
