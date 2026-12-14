import type { ComponentMeta } from "../meta";

export const sliderMeta = {
  component: "Slider",
  whenNotToUse: [
    {
      when: "The value has only a few named stops (compact or comfortable, small or large)",
      why: "A slider suggests any value in between; named stops read better as words.",
      instead: "<Select> or <SegmentedControl>",
    },
    {
      when: "A precise number the person types (a port, a size in px)",
      why: "Dragging to an exact number is fiddly.",
      instead: "<TextField>",
    },
  ],
  limits: { maxLabelChars: 32 },
  aliases: ["range", "value slider"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<Slider label="Contrast" value={contrast} min={0.8} max={1.4} step={0.05} format={percent} onValueChange={setContrast} onReset={resetContrast} />',
} satisfies ComponentMeta;
