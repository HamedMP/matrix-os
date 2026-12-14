import { Box, CodeXml, Feather, FlaskConical, Laptop, Layers, Leaf, Rocket, Star } from "lucide-react";

export const colors = {
  Amber: "#b96e09", Blue: "#3261dc", Violet: "#9353c1", Teal: "#148574",
  Rose: "#d24669", Orange: "#dd5c24", Green: "#469439", Graphite: "#626773",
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
