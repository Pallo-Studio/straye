// Cloning a file (file-shell.ts cloneFrom): every upload the source's shell and pages point at is copied under the
// copy's own prefix, and the copy points at those, so deleting the source for good (which purges its assets) can't
// blank the copy.

/** `json` with the source's asset URLs moved to the copy's, and the asset names it mentioned. */
export function moveAssetUrls(json: string, sourceFileId: string, fileId: string): { json: string; assets: string[] } {
  const oldPrefix = `/api/assets/assets/${sourceFileId}/`;
  const newPrefix = `/api/assets/assets/${fileId}/`;
  const assets = new Set<string>();
  for (const match of json.matchAll(/\/api\/assets\/assets\/[\w-]+\/([a-f0-9]{24}\.\w+)/g)) {
    if (match[0].startsWith(oldPrefix)) assets.add(match[1] as string);
  }
  return { json: json.replaceAll(oldPrefix, newPrefix), assets: [...assets] };
}

/**
 * Copies the named uploads from the source's prefix to the copy's, a file at a time and streamed, so a large video
 * never sits whole in a Durable Object's memory. Missing ones are skipped. Returns how many were copied.
 */
export async function copyAssets(
  bucket: Pick<R2Bucket, "get" | "put">,
  sourceFileId: string,
  fileId: string,
  names: Iterable<string>,
): Promise<number> {
  let copied = 0;
  for (const name of names) {
    const object = await bucket.get(`assets/${sourceFileId}/${name}`);
    if (!object) continue;
    const options = {
      httpMetadata: object.httpMetadata,
      customMetadata: { ...object.customMetadata, fileId },
    };
    // R2 takes a stream only when its length is known; FixedLengthStream says so. Outside Workers (tests), read it.
    const Fixed = (globalThis as { FixedLengthStream?: typeof FixedLengthStream }).FixedLengthStream;
    if (Fixed && object.body) {
      const { readable, writable } = new Fixed(object.size);
      const piping = object.body.pipeTo(writable);
      await bucket.put(`assets/${fileId}/${name}`, readable, options);
      await piping;
    } else {
      await bucket.put(`assets/${fileId}/${name}`, await object.arrayBuffer(), options);
    }
    copied++;
  }
  return copied;
}
