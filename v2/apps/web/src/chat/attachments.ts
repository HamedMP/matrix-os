import { attachmentLimits, ImageMimeType, type AttachmentId, type UploadAttachment } from "@mos/contracts";

const byExtension: Readonly<Record<string, ImageMimeType>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export class AttachmentProblem extends Error {}

const mimeOf = (file: File): ImageMimeType | null => {
  const declared = ImageMimeType.safeParse(file.type.toLowerCase());
  if (declared.success) return declared.data;
  if (file.type && file.type !== "application/octet-stream") return null;
  return byExtension[file.name.split(".").at(-1)?.toLowerCase() ?? ""] ?? null;
};

const base64Of = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      resolve(result.slice(result.indexOf(",") + 1));
    });
    reader.addEventListener("error", () => reject(new AttachmentProblem("Could not read the image.")));
    reader.readAsDataURL(blob);
  });

const shrink = async (file: File, mimeType: ImageMimeType): Promise<{ blob: Blob; mimeType: ImageMimeType }> => {
  if (mimeType === "image/gif") return { blob: file, mimeType };
  const bitmap = await createImageBitmap(file).catch((error: unknown) => {
    if (!(error instanceof DOMException)) throw error;
    throw new AttachmentProblem("This image could not be opened.");
  });
  const edge = Math.max(bitmap.width, bitmap.height);
  if (edge <= attachmentLimits.imageEdge && file.size <= attachmentLimits.imageBytes / 2) {
    bitmap.close();
    return { blob: file, mimeType };
  }
  const scale = Math.min(1, attachmentLimits.imageEdge / edge);
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const target: ImageMimeType = mimeType === "image/png" ? "image/png" : "image/webp";
  const blob = await canvas.convertToBlob({ type: target, quality: 0.9 });
  return { blob, mimeType: target };
};

export const prepareImage = async (file: File): Promise<UploadAttachment> => {
  const mimeType = mimeOf(file);
  if (!mimeType) throw new AttachmentProblem("Only PNG, JPEG, GIF and WebP images can be attached.");
  const prepared = await shrink(file, mimeType);
  if (prepared.blob.size > attachmentLimits.imageBytes) throw new AttachmentProblem("Images can be up to 10 MB.");
  const name = (file.name || "Pasted image").slice(0, 255);
  return { name, mimeType: prepared.mimeType, data: await base64Of(prepared.blob) };
};

const previews = new Map<AttachmentId, string>();
const maxPreviews = 64;

export const rememberPreview = (id: AttachmentId, url: string) => {
  previews.delete(id);
  previews.set(id, url);
  for (const [old, oldUrl] of previews) {
    if (previews.size <= maxPreviews) break;
    previews.delete(old);
    URL.revokeObjectURL(oldUrl);
  }
};

export const previewOf = (id: AttachmentId) => previews.get(id);

export const blobOf = (data: string, mimeType: ImageMimeType) => {
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  return new Blob([bytes], { type: mimeType });
};
