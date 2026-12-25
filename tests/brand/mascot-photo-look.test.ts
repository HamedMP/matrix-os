import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { MASCOT_FUR_COLOURS, dominantColour, mascotFur, nearestMascotColour, photoMascotLook, resolveMascotAsset } from "../../packages/brand/src/mascot/index.js";

function image(fill: [number, number, number, number], count: number, extra: Array<[[number, number, number, number], number]> = []): Uint8ClampedArray {
  const pixels: number[] = [];
  for (let i = 0; i < count; i += 1) pixels.push(...fill);
  for (const [colour, n] of extra) for (let i = 0; i < n; i += 1) pixels.push(...colour);
  return new Uint8ClampedArray(pixels);
}
const rgb = (hex: string) => { const v = Number.parseInt(hex.slice(1), 16); return { r: v >> 16 & 255, g: v >> 8 & 255, b: v & 255 }; };

describe("photo → plush look (83.9)", () => {
  it("maps every palette colour to itself", () => {
    for (const colour of MASCOT_FUR_COLOURS) expect(nearestMascotColour(rgb(mascotFur[colour]))).toBe(colour);
  });

  it("finds a ginger cat on a white background, ignoring the background and transparent pixels", () => {
    const cat = image([255, 255, 255, 255], 600, [[[236, 140, 60, 255], 300], [[20, 200, 20, 0], 500]]);
    expect(dominantColour(cat)).toEqual({ r: 236, g: 140, b: 60 });
    expect(photoMascotLook(cat)?.colour).toBe("tangerine");
  });

  it("falls back to the average for an all-white photo, and null for nothing visible", () => {
    expect(photoMascotLook(image([250, 250, 250, 255], 10))?.colour).toBe("cream");
    expect(photoMascotLook(image([0, 0, 0, 0], 10))).toBeNull();
    expect(photoMascotLook(new Uint8ClampedArray())).toBeNull();
  });

  it("always yields a valid user look; heads with user accessories render the plush head", () => {
    fc.assert(fc.property(fc.uint8Array({ minLength: 4, maxLength: 400 }), (bytes) => {
      const look = photoMascotLook(bytes);
      if (!look) return;
      expect(MASCOT_FUR_COLOURS).toContain(look.colour);
      expect(["none", "bow_tie", "headphones", "beret", "scarf", "beanie", "laptop"]).toContain(look.accessory);
    }));
    expect(resolveMascotAsset(photoMascotLook(image([243, 239, 226, 255], 4))!, 120).kind).toBe("head");
  });
});
