import { type SocialImage, setPageSeo } from "@straye/doc";
import { renderNode } from "../export";
import type { EditorStore } from "../store";

// The social image (og:image): a frame drawn at 1200 by 630, the size X, LinkedIn, Facebook and iMessage show
// large, and uploaded with the file's other images so the head can point at a lasting URL.

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

/**
 * Draws a frame to fill 1200 by 630: scaled to cover, centred across and kept to the top, where a page's hero is.
 * A frame made at 1200 by 630 comes out exactly as designed.
 */
export async function renderSocialImage(store: EditorStore, frameId: string): Promise<Blob> {
  // Its artboard may be off screen and so not mounted (canvas/board-plan.ts): it is mounted while this reads it.
  const release = await store.mounted([frameId]);
  try {
    return await renderSocialImageMounted(store, frameId);
  } finally {
    release();
  }
}

async function renderSocialImageMounted(store: EditorStore, frameId: string): Promise<Blob> {
  const element = store.elements.get(frameId);
  if (!element) throw new Error("That frame isn't on the canvas right now. Open its page first.");
  const width = Math.max(1, element.offsetWidth);
  const height = Math.max(1, element.offsetHeight);
  const scale = Math.max(OG_WIDTH / width, OG_HEIGHT / height);
  const picture = await renderNode(store, frameId, { format: "png", scale });
  const bitmap = await createImageBitmap(picture);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = OG_WIDTH;
    canvas.height = OG_HEIGHT;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser can't draw the image.");
    const drawnWidth = width * scale;
    context.drawImage(bitmap, (OG_WIDTH - drawnWidth) / 2, 0, drawnWidth, height * scale);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The image came out empty."))), "image/png"),
    );
  } finally {
    bitmap.close();
  }
}

/** Renders `sourceId` as the social image of the page `frameId` and stores it there. */
export async function setFrameAsSocialImage(store: EditorStore, frameId: string, sourceId: string): Promise<void> {
  if (!store.upload) throw new Error("Uploads aren't available here.");
  const blob = await renderSocialImage(store, sourceId);
  const url = await store.upload(blob);
  const alt = store.node(frameId)?.seo?.socialImage?.alt;
  const image: SocialImage = {
    url,
    frameId: sourceId,
    width: OG_WIDTH,
    height: OG_HEIGHT,
    renderedAt: Date.now(),
    ...(alt ? { alt } : {}),
  };
  store.edit((doc) => setPageSeo(doc, frameId, { socialImage: image }));
}

/** Uploads a picked picture as the page's social image, with its own size. */
export async function uploadSocialImage(store: EditorStore, frameId: string, file: File): Promise<void> {
  if (!store.upload) throw new Error("Uploads aren't available here.");
  const [url, size] = await Promise.all([
    store.upload(file),
    createImageBitmap(file).then(
      (bitmap) => {
        const out = { width: bitmap.width, height: bitmap.height };
        bitmap.close();
        return out;
      },
      () => null,
    ),
  ]);
  const image: SocialImage = { url, ...(size ?? {}) };
  store.edit((doc) => setPageSeo(doc, frameId, { socialImage: image }));
}
