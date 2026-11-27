/** Normalize custom images to a small, transparent PNG before uploading. */
export async function prepareProjectImage(file: File): Promise<ArrayBuffer> {
  if (!file.type.startsWith("image/") || file.size > 10 * 1024 * 1024) throw new Error("Choose an image under 10 MB.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error("This image could not be read.");
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This image could not be prepared.");
    const scale = Math.min(256 / image.naturalWidth, 256 / image.naturalHeight);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    context.drawImage(image, (256 - width) / 2, (256 - height) / 2, width, height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (value) => (value ? resolve(value) : reject(new Error("This image could not be prepared."))),
        "image/png",
      ),
    );
    return await blob.arrayBuffer();
  } catch {
    throw new Error("Choose a readable image under 10 MB.");
  } finally {
    URL.revokeObjectURL(url);
  }
}
