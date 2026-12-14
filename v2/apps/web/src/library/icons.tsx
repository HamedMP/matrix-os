import { LibraryColor, type LibraryIcon } from "@mos/contracts";
import { ColorSwatch, PlaceIcon } from "@mos/ui/components/place-icon";
import {
  BookOpen,
  Box,
  CodeXml,
  Feather,
  FlaskConical,
  Folder,
  Globe,
  Heart,
  Laptop,
  Layers,
  Leaf,
  Rocket,
  Star,
  type LucideIcon,
} from "lucide-react";

type Glyph = Exclude<LibraryIcon, "letter">;

const glyphs: Record<Glyph, LucideIcon> = {
  folder: Folder,
  rocket: Rocket,
  layers: Layers,
  feather: Feather,
  box: Box,
  code: CodeXml,
  book: BookOpen,
  flask: FlaskConical,
  globe: Globe,
  star: Star,
  heart: Heart,
  leaf: Leaf,
  laptop: Laptop,
};

const iconLabels: Record<Glyph, string> = {
  folder: "Folder",
  rocket: "Rocket",
  layers: "Layers",
  feather: "Feather",
  box: "Box",
  code: "Code",
  book: "Book",
  flask: "Lab",
  globe: "Globe",
  star: "Star",
  heart: "Heart",
  leaf: "Leaf",
  laptop: "Laptop",
};

const colorLabels: Record<LibraryColor, string> = {
  amber: "Amber",
  teal: "Teal",
  gray: "Gray",
  orange: "Orange",
  green: "Green",
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
};

type Labelled = { readonly name: string; readonly icon: LibraryIcon; readonly color: LibraryColor };

const GlyphIcon = ({ icon }: { readonly icon: Glyph }) => {
  const Icon = glyphs[icon];
  return <Icon />;
};

export const libraryIcon = (item: Labelled, size: "sm" | "lg" = "sm") => (
  <PlaceIcon
    icon={item.icon === "letter" ? null : <GlyphIcon icon={item.icon} />}
    letter={item.name}
    color={item.color}
    size={size}
  />
);

const markGlyphs = ["layers", "code", "feather", "rocket", "star", "leaf", "flask", "laptop", "box"] as const;

export const markIcons = markGlyphs.map((icon) => ({
  value: icon,
  label: iconLabels[icon],
  icon: <GlyphIcon icon={icon} />,
}));

export const markColors = LibraryColor.options.map((color) => ({ value: color, label: colorLabels[color] }));

export const presetColor = (index: number): LibraryColor =>
  LibraryColor.options[index % LibraryColor.options.length] ?? "gray";

export const colorSwatches = LibraryColor.options.map((color) => ({
  value: color,
  label: colorLabels[color],
  content: <ColorSwatch color={color} />,
}));
