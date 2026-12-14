import type { SyntheticEvent } from "react";

import { cn } from "../lib/utils";

type CheckeredImageProps = {
  readonly src: string;
  readonly alt: string;
  readonly fit: "contain" | "natural" | "thumbnail";
  readonly scale?: number;
  readonly natural?: { readonly width: number; readonly height: number } | null;
  readonly onLoad?: (event: SyntheticEvent<HTMLImageElement>) => void;
  readonly onError?: () => void;
};

const checker =
  "bg-[conic-gradient(var(--sidebar-hover)_25%,var(--background)_0_50%,var(--sidebar-hover)_0_75%,var(--background)_0)] bg-size-[16px_16px] shadow-[0_1px_2px_var(--shadow-contact)]";

const fits = {
  contain: cn(checker, "max-h-full max-w-full object-contain"),
  natural: cn(checker, "max-w-none"),
  thumbnail: "max-h-full max-w-full object-contain",
} as const;

const CheckeredImage = ({ src, alt, fit, scale = 1, natural, onLoad, onError }: CheckeredImageProps) => (
  <img
    src={src}
    alt={alt}
    draggable={false}
    decoding="async"
    onLoad={onLoad}
    onError={onError}
    style={fit === "natural" && natural ? { width: natural.width * scale, height: natural.height * scale } : undefined}
    className={cn("block select-none", fits[fit])}
  />
);

export { CheckeredImage };
