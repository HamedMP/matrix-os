import { LibraryColor, LibraryIcon } from "@mos/contracts";
import { ColorSwatch, PlaceIcon } from "@mos/ui/components/place-icon";
import {
  BookOpen,
  Box,
  Code,
  Feather,
  FlaskConical,
  Folder,
  Globe,
  Heart,
  Layers,
  Rocket,
  Star,
  type LucideIcon,
} from "lucide-react";

const glyphs: Record<Exclude<LibraryIcon, "letter">, LucideIcon> = {
  folder: Folder,
  rocket: Rocket,
  layers: Layers,
  feather: Feather,
  box: Box,
  code: Code,
  book: BookOpen,
  flask: FlaskConical,
  globe: Globe,
  star: Star,
  heart: Heart,
};

const iconLabels: Record<LibraryIcon, string> = {
  letter: "First letter",
  folder: "Folder",
  rocket: "Rocket",
  layers: "Layers",
  feather: "Feather",
  box: "Box",
  code: "Code",
  book: "Book",
  flask: "Flask",
  globe: "Globe",
  star: "Star",
  heart: "Heart",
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

const Glyph = ({ icon }: { readonly icon: Exclude<LibraryIcon, "letter"> }) => {
  const Icon = glyphs[icon];
  return <Icon />;
};

export const libraryIcon = (item: Labelled, size: "sm" | "lg" = "sm") => (
  <PlaceIcon
    icon={item.icon === "letter" ? null : <Glyph icon={item.icon} />}
    letter={item.name}
    color={item.color}
    size={size}
  />
);

export const iconSwatches = (item: Labelled) =>
  LibraryIcon.options.map((icon) => ({
    value: icon,
    label: iconLabels[icon],
    content: libraryIcon({ ...item, icon }),
  }));

export const colorSwatches = LibraryColor.options.map((color) => ({
  value: color,
  label: colorLabels[color],
  content: <ColorSwatch color={color} />,
}));
