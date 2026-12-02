// Fetching a file someone named by URL, on the server (place_rive's and place_spline's url, the editor's pasted
// Spline scene): https only, every redirect checked by `mayFetch` before it is followed (render/network.ts mayLoad:
// no hosts inside the deployment's network), connections made by `fetcher` (render/network.ts publicFetch, which
// checks each address it dials), and no more than `maxBytes` read, whatever the response says its length is.
// `fail` throws the caller's own error kind (a ToolError over MCP, a ConvexError from an action).

export type CappedFetch = {
  mayFetch: (url: string) => Promise<boolean>;
  fetcher?: typeof fetch;
  maxBytes: number;
  /** Said when the file is larger than maxBytes. */
  tooLarge: string;
  /** Said when the server answers with an error status; without it, the URL and the status. */
  refused?: (status: number) => string;
  fail: (message: string) => never;
};

export async function fetchCapped(url: string, options: CappedFetch): Promise<Uint8Array> {
  const { mayFetch, fetcher = fetch, maxBytes, tooLarge, refused, fail } = options;
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    if (!/^https:\/\//i.test(current)) fail("url must be an https URL.");
    if (!(await mayFetch(current))) fail(`Straye can't fetch ${current}.`);
    // A connection the fetcher refuses (publicFetch: an address inside) reads as the refusal above, whatever the
    // reason, so failures say nothing about what answers inside.
    let response: Response;
    try {
      response = await fetcher(current, { redirect: "manual" });
    } catch {
      return fail(`Straye can't fetch ${current}.`);
    }
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      current = new URL(location, current).href;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      fail(refused ? refused(response.status) : `Fetching ${current} answered ${response.status}.`);
    }
    if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
      await response.body?.cancel();
      fail(tooLarge);
    }
    const reader = response.body?.getReader();
    if (!reader) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > maxBytes) fail(tooLarge);
      return bytes;
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        fail(tooLarge);
      }
      parts.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.byteLength;
    }
    return bytes;
  }
  return fail("The url redirected too many times.");
}
