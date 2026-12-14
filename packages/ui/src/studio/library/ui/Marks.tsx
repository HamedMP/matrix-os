import { Box, CodeXml, Feather, FlaskConical, Laptop, Layers, Leaf, Rocket, Star } from "lucide-react";
import { STUDIO_TOKENS } from "@matrix-os/brand/studio";

// Spaces persist a color value, so the palette takes its fixed values from the theme export.
export const colors = {
  Amber: STUDIO_TOKENS.light["place-mark-amber"],
  Blue: STUDIO_TOKENS.light["place-mark-blue"],
  Violet: STUDIO_TOKENS.light["place-mark-violet"],
  Teal: STUDIO_TOKENS.light["place-mark-teal"],
  Rose: STUDIO_TOKENS.light["place-mark-rose"],
  Orange: STUDIO_TOKENS.light["place-mark-orange"],
  Green: STUDIO_TOKENS.light["place-mark-green"],
  Graphite: STUDIO_TOKENS.light["place-mark-graphite"],
};
export const icons = { Layers, Code: CodeXml, Feather, Rocket, Star, Leaf, Lab: FlaskConical, Laptop, Box };
const presets = Object.values(colors);
export const preset = (index: number) => presets[index % presets.length];
export const symbol = (index: number): keyof typeof icons => (["Rocket", "Layers", "Feather", "Box"] as const)[index] ?? "Layers";

export function SpaceMark({ space, idx = 0 }: { space?: { icon?: string | null; color?: string | null }; idx?: number }) {
  const key = space?.icon && Object.hasOwn(icons, space.icon) ? space.icon as keyof typeof icons : symbol(idx);
  const Mark = icons[key];
  return <Mark className="st-lib-space-mark" style={{ color: space?.color || preset(idx) }} aria-hidden />;
}
