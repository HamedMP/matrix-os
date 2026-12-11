const MAX_DECODE_PIXELS = 16_000_000;
const COMPRESSION_STEPS = [1, 0.8, 0.62, 0.48, 0.34, 0.24] as const;

export async function fitImageToSave(dataUrl: string, byteBudget: number): Promise<string> {
  if (dataUrl.length <= byteBudget) return dataUrl;
  const source = new Image();
  source.src = dataUrl;
  await source.decode();
  if (!source.naturalWidth || !source.naturalHeight || source.naturalWidth * source.naturalHeight > MAX_DECODE_PIXELS) {
    throw new Error("Image dimensions are too large");
  }
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Image conversion is unavailable");
  const maxSide = Math.min(1600, Math.max(source.naturalWidth, source.naturalHeight));
  for (const step of COMPRESSION_STEPS) {
    const scale = (maxSide * step) / Math.max(source.naturalWidth, source.naturalHeight);
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const fitted = canvas.toDataURL("image/webp", 0.86);
    if (fitted.length <= byteBudget) return fitted;
  }
  throw new Error("Image exceeds its save budget");
}
