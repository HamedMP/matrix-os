import { colorRoles, type ColorRole, type ThemeDocument } from "@mos/contracts";
import { colors } from "@mos/ui/tokens";

import { changeContrast, readColor, writeColor } from "./color";

export type Palette = Record<ColorRole, string>;

export function resolve(theme: ThemeDocument, mode: keyof typeof colors): Palette {
  const palette: Palette = { ...colors[mode] };
  for (const role of colorRoles) {
    palette[role] = theme[mode][role] ?? palette[role];
  }

  const { contrast = 1, translucency = 0 } = theme.interface ?? {};
  if (contrast !== 1) {
    const surface = readColor(palette.background).l;
    for (const role of ["border", "input", "foreground", "muted", "muted-foreground", "faint-foreground"] as const) {
      palette[role] = changeContrast(palette[role], surface, contrast);
    }
  }
  if (translucency > 0) {
    for (const role of ["chrome", "card", "popover"] as const) {
      const color = readColor(palette[role]);
      palette[role] = writeColor({ ...color, alpha: color.alpha * (1 - translucency) });
    }
  }
  return palette;
}

export function cssDeclarations(palette: Palette) {
  return Object.fromEntries(colorRoles.map((role) => [`--${role}`, palette[role]]));
}
