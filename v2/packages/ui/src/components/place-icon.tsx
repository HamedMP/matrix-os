import type { ReactNode } from "react";

import { cn } from "../lib/utils";

type TagColor = "amber" | "blue" | "purple" | "teal" | "pink" | "orange" | "green" | "gray";

const iconTones: Record<TagColor, string> = {
  gray: "[&>svg]:text-muted-foreground!",
  amber: "[&>svg]:text-tag-amber!",
  teal: "[&>svg]:text-tag-teal!",
  orange: "[&>svg]:text-tag-orange!",
  green: "[&>svg]:text-tag-green!",
  blue: "[&>svg]:text-tag-blue!",
  purple: "[&>svg]:text-tag-purple!",
  pink: "[&>svg]:text-tag-pink!",
};

const letterTones: Record<TagColor, string> = {
  gray: "text-foreground",
  amber: "text-tag-amber",
  teal: "text-tag-teal",
  orange: "text-tag-orange",
  green: "text-tag-green",
  blue: "text-tag-blue",
  purple: "text-tag-purple",
  pink: "text-tag-pink",
};

const swatchTones: Record<TagColor, string> = {
  gray: "bg-muted-foreground",
  amber: "bg-tag-amber",
  teal: "bg-tag-teal",
  orange: "bg-tag-orange",
  green: "bg-tag-green",
  blue: "bg-tag-blue",
  purple: "bg-tag-purple",
  pink: "bg-tag-pink",
};

type PlaceIconProps = {
  readonly icon: ReactNode;
  readonly letter: string;
  readonly color: TagColor;
  readonly size?: "sm" | "lg";
};

const PlaceIcon = ({ icon, letter, color, size = "sm" }: PlaceIconProps) =>
  icon === null ? (
    <span
      data-slot="place-icon"
      aria-hidden="true"
      className={`inline-grid shrink-0 place-items-center rounded-sm border border-border bg-card leading-none font-medium ${size === "lg" ? "size-7 text-body" : "size-4.5 text-caption"} ${letterTones[color]}`}
    >
      {[...letter.trim().toLowerCase()][0] ?? "·"}
    </span>
  ) : (
    <span
      data-slot="place-icon"
      aria-hidden="true"
      className={cn(
        "inline-grid shrink-0 place-items-center",
        size === "lg" ? "size-7 [&>svg]:size-5!" : "size-4.5 [&>svg]:size-4",
        iconTones[color],
      )}
    >
      {icon}
    </span>
  );

const ColorSwatch = ({ color }: { readonly color: TagColor }) => (
  <span aria-hidden="true" className={cn("inline-block size-3.5 rounded-full", swatchTones[color])} />
);

export { ColorSwatch, PlaceIcon, type TagColor };
