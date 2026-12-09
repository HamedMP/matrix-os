import { z } from "zod/v4";

/** FR-8: four integer sliders 0–100, left pole at 0. Traits shape instructions only, never authority. */
export const RABBIT_SLIDERS = [
  { key: "careful_bold", left: "Careful", right: "Bold" },
  { key: "concise_thorough", left: "Concise", right: "Thorough" },
  { key: "asks_does", left: "Asks first", right: "Just does it" },
  { key: "formal_casual", left: "Formal", right: "Casual" },
] as const;
export type RabbitSliderKey = (typeof RABBIT_SLIDERS)[number]["key"];

const SliderValue = z.number().int().min(0).max(100);
export const RabbitSlidersSchema = z.object({
  careful_bold: SliderValue,
  concise_thorough: SliderValue,
  asks_does: SliderValue,
  formal_casual: SliderValue,
}).strict();
export type RabbitSliders = z.infer<typeof RabbitSlidersSchema>;
export const DEFAULT_RABBIT_SLIDERS: RabbitSliders = { careful_bold: 50, concise_thorough: 50, asks_does: 50, formal_casual: 50 };

export const RabbitTraitChipSchema = z.string().trim().min(1).max(24).regex(/^[\p{L}\p{N} '&-]+$/u);
export const RabbitTraitChipsSchema = z.array(RabbitTraitChipSchema).max(5)
  .refine((chips) => new Set(chips.map((chip) => chip.toLowerCase())).size === chips.length, { message: "Traits must be unique" });

/** Band phrase for `aria-valuetext` and instructions ("Mostly careful"). */
export function sliderBandPhrase(key: RabbitSliderKey, value: number): string {
  const slider = RABBIT_SLIDERS.find((entry) => entry.key === key)!;
  const left = slider.left.toLowerCase();
  const right = slider.right.toLowerCase();
  if (value <= 15) return `Very ${left}`;
  if (value <= 40) return `Mostly ${left}`;
  if (value < 60) return `Balanced`;
  if (value < 85) return `Mostly ${right}`;
  return `Very ${right}`;
}
