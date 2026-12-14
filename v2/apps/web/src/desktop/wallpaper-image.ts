import { maxWallpaperDataLength, maxWallpaperPhotoBytes, wallpaperImageType } from "@mos/contracts";

const fileData = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("error", () => reject(new Error("Could not read the photo.")), { once: true });
    reader.addEventListener(
      "load",
      () => {
        if (typeof reader.result === "string") resolve(reader.result);
        else reject(new Error("Could not read the photo."));
      },
      { once: true },
    );
    reader.readAsDataURL(blob);
  });

const encode = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob?.type === "image/webp") resolve(blob);
        else reject(new Error("Could not prepare the photo."));
      },
      "image/webp",
      quality,
    );
  });

export const wallpaperData = async (input: File | Uint8Array) => {
  const bytesLength = input instanceof File ? input.size : input.byteLength;
  if (bytesLength === 0 || bytesLength > maxWallpaperPhotoBytes) {
    throw new Error("Choose a JPEG, PNG or WebP photo up to 10 MB.");
  }
  const bytes = input instanceof File ? new Uint8Array(await input.slice(0, 12).arrayBuffer()) : input;
  const type = wallpaperImageType(bytes);
  if (!type) throw new Error("Choose a JPEG, PNG or WebP photo.");
  const source = input instanceof File ? input : new Blob([new Uint8Array(input)], { type });
  const image = await createImageBitmap(source);
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare the photo.");
    const edge = Math.max(image.width, image.height);
    const ranges = [
      [2560, 0.88],
      [1920, 0.78],
      [1280, 0.72],
      [800, 0.64],
    ] as const;
    const attempt = async (index: number): Promise<string> => {
      const pair = ranges[index];
      if (!pair) throw new Error("Could not prepare the photo.");
      const [size, quality] = pair;
      const scale = Math.min(1, size / edge);
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await encode(canvas, quality);
      return Math.ceil(blob.size / 3) * 4 + 23 <= maxWallpaperDataLength ? fileData(blob) : attempt(index + 1);
    };
    return await attempt(0);
  } finally {
    image.close();
  }
};
