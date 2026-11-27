// Uploaded images live at /api/assets/..., which only resolves inside Straye. Code copied out of the editor
// (JSX, Tailwind, HTML) goes into someone's project, so its image URLs are made absolute on the way out.

export function absoluteAssetUrls(code: string, origin: string): string {
  const base = origin.replace(/\/+$/, "");
  // Right after a quote, a bracket, or the &quot; of an escaped HTML attribute: a URL, not words about one.
  return code.replace(/(["'(;])\/api\/assets\//g, `$1${base}/api/assets/`);
}
