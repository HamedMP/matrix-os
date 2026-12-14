import type { ThemeDocument } from "@mos/contracts";

import { writeColor } from "./color";

export const matrix: ThemeDocument = { version: 1, id: "matrix", name: "Matrix", light: {}, dark: {} };

function tinted(name: string, hue: number, strength: number): ThemeDocument {
  function palette(dark: boolean) {
    const tone = (lightness: number, darkLightness: number, chroma = 0.009) =>
      writeColor({ l: dark ? darkLightness : lightness, c: chroma * strength, h: hue, alpha: 1 });
    const text = tone(0.21, 0.94, 0.017);
    const raised = tone(0.998, 0.231, 0.004);
    return {
      background: tone(0.987, 0.168, 0.006),
      foreground: text,
      chrome: tone(0.956, 0.203, 0.014),
      card: raised,
      "card-foreground": text,
      popover: raised,
      "popover-foreground": text,
      muted: tone(0.971, 0.19),
      "muted-foreground": tone(0.49, 0.735, 0.022),
      "faint-foreground": tone(0.69, 0.54, 0.018),
      accent: tone(0.938, 0.285, 0.038),
      "accent-foreground": tone(0.285, 0.92, 0.048),
      "sidebar-hover": tone(0.924, 0.26, 0.021),
      "sidebar-selected": tone(0.89, 0.318, 0.044),
      primary: tone(0.435, 0.795, 0.106),
      "primary-foreground": tone(0.994, 0.165),
      secondary: tone(0.951, 0.277, 0.015),
      "secondary-foreground": text,
      border: tone(0.902, 0.297, 0.015),
      input: tone(0.848, 0.371, 0.019),
      ring: tone(0.575, 0.68, 0.113),
    };
  }
  return { version: 1, id: name.toLowerCase(), name, light: palette(false), dark: palette(true) };
}

export const presets: readonly ThemeDocument[] = [
  matrix,
  tinted("Graphite", 260, 0.45),
  tinted("Ocean", 238, 1),
  tinted("Grove", 155, 0.9),
  tinted("Ember", 42, 1.08),
  tinted("Iris", 296, 1.15),
];
