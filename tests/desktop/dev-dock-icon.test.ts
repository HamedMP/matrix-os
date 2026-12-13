import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { macArtwork, padDockBitmap } from "../../desktop/src/main/platform/dev-dock-icon";

it("keeps the entire rounded Mac artwork and leaves transparent Dock margins on every side", () => {
  const pixel = Buffer.alloc(410 * 410 * 4, 255);
  pixel[3] = 0;
  const padded = padDockBitmap(pixel);
  const alpha = (x: number, y: number) => padded[(y * 512 + x) * 4 + 3];
  expect(padded.length).toBe(512 * 512 * 4);
  for (const i of [0, 50, 461, 511]) {
    expect(alpha(i, 256)).toBe(0);
    expect(alpha(256, i)).toBe(0);
  }
  expect(alpha(51, 51)).toBe(0);
  expect(alpha(52, 51)).toBe(255);
  expect(alpha(460, 460)).toBe(255);
});

it("uses Studio yellow behind a contrasting rabbit and preserves transparency", () => {
  const bitmap = Buffer.alloc(410 * 410 * 4);
  bitmap.set([92, 110, 99, 255, 255, 255, 255, 255, 46, 55, 49, 128]);
  const offset = (51 * 512 + 51) * 4;
  // Electron on macOS supplies a premultiplied BGRA bitmap.
  expect([...padDockBitmap(bitmap).subarray(offset, offset + 12)]).toEqual([
    21, 204, 250, 255, 20, 23, 26, 255, 11, 102, 125, 128,
  ]);
});

it("uses actual transparent 512px Mac artwork even when Electron cannot decode icns", () => {
  const png = macArtwork(readFileSync("desktop/build/icon.icns"));
  expect(png.toString("ascii", 1, 4)).toBe("PNG");
  expect(png.readUInt32BE(16)).toBe(512);
  expect(png[25]).toBe(6);
  expect(() => macArtwork(Buffer.from("icns0000bad!0000"))).toThrow();
});
