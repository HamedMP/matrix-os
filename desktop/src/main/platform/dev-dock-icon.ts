import { readFile } from "node:fs/promises";
import type { NativeImage, nativeImage } from "electron";

// The Mac artwork has rounded transparent corners, but fills its whole canvas.
// Centre it at the same 80% optical size as neighbouring icons in the Dock.
const size = 512;
const art = 410;
const margin = (size - art) / 2;
const stride = 4;

export function padDockBitmap(bitmap: Buffer): Buffer {
  if (bitmap.length !== art * art * stride) throw new Error("Unexpected Dock artwork dimensions");
  const canvas = Buffer.alloc(size * size * stride);
  // The stable icon is a white mark on sage. Use its luminance as the
  // antialiased mask and keep the original rounded silhouette. BGRA order.
  const yellow = [21, 204, 250]; // Studio yellow #facc15
  const ink = [20, 23, 26];
  for (let y = 0; y < art; y++) {
    for (let x = 0; x < art; x++) {
      const src = (y * art + x) * stride;
      const alpha = bitmap[src + 3]!;
      if (!alpha) continue;
      const intensity = ((bitmap[src]! + bitmap[src + 1]! + bitmap[src + 2]!) * 85) / alpha;
      const mark = Math.max(0, Math.min(1, (intensity - 135) / 115));
      const dst = ((y + margin) * size + x + margin) * stride;
      for (let c = 0; c < 3; c++) {
        canvas[dst + c] = Math.round(((yellow[c]! * (1 - mark) + ink[c]! * mark) * alpha) / 255);
      }
      canvas[dst + 3] = alpha;
    }
  }
  return canvas;
}

// Electron's nativeImage decoder doesn't load .icns directly. Use the ic09 PNG
// already present in Matrix's own bundle, so the brand asset stays in sync.
export function macArtwork(icon: Buffer): Buffer {
  if (icon.toString("ascii", 0, 4) !== "icns") throw new Error("Invalid Mac artwork");
  for (let offset = 8; offset + 8 <= icon.length; ) {
    const length = icon.readUInt32BE(offset + 4);
    if (length < 8 || length > icon.length - offset) break;
    if (icon.toString("ascii", offset, offset + 4) === "ic09") {
      return icon.subarray(offset + 8, offset + length);
    }
    offset += length;
  }
  throw new Error("Missing 512px Mac artwork");
}

export async function devDockIcon(images: typeof nativeImage, path: string): Promise<NativeImage> {
  const original = images.createFromBuffer(macArtwork(await readFile(path)));
  if (original.isEmpty()) throw new Error("Missing Mac Dock artwork");
  const bitmap = original.resize({ width: art, height: art, quality: "best" }).toBitmap({ scaleFactor: 1 });
  return images.createFromBitmap(padDockBitmap(bitmap), { width: size, height: size });
}
