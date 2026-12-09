/** Largest photo the look step reads; bigger files are refused before decoding. */
export const PHOTO_MAX_BYTES = 20 * 1024 * 1024;
const SAMPLE = 32;

export class PhotoReadError extends Error {
  constructor(readonly reason: "not_image" | "too_large" | "unreadable") {
    super(reason);
    this.name = "PhotoReadError";
  }
}

/**
 * 83.9: decodes a photo on this computer into 32x32 RGBA pixels. Nothing is
 * uploaded or stored; the caller keeps only the derived look.
 */
export async function readPhotoPixels(file: Blob): Promise<Uint8ClampedArray> {
  if (!file.type.startsWith("image/")) throw new PhotoReadError("not_image");
  if (file.size > PHOTO_MAX_BYTES) throw new PhotoReadError("too_large");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { resizeWidth: SAMPLE, resizeHeight: SAMPLE, resizeQuality: "low" });
  } catch (error: unknown) {
    if (error instanceof DOMException || error instanceof TypeError) throw new PhotoReadError("unreadable");
    throw error;
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = SAMPLE;
    canvas.height = SAMPLE;
    const context = canvas.getContext("2d");
    if (!context) throw new PhotoReadError("unreadable");
    context.drawImage(bitmap, 0, 0, SAMPLE, SAMPLE);
    return context.getImageData(0, 0, SAMPLE, SAMPLE).data;
  } finally {
    bitmap.close();
  }
}
