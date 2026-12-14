import type { ComponentMeta } from "../meta";

export const appIconMeta = {
  component: "AppIcon",
  whenNotToUse: [
    {
      when: "An icon in a row, tab, menu or button",
      why: "App icons are the sculpted 3D artwork from Figma (Board / App icons · Matrix 3D); at 14–16 px inside dense UI they compete with text.",
      instead: "a lucide icon",
    },
    {
      when: "An app that has no exported icon yet",
      why: "Icons come from Figma, never redrawn; a stand-in drawing drifts from the designed set.",
      instead: "export the app/<slug> symbol from Figma into packages/ui/src/assets/apps first",
    },
  ],
  aliases: ["3D app icon"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<AppTile size="dock" icon={<AppIcon name="notes" />} />',
} satisfies ComponentMeta;
