import type { ComponentMeta } from "../meta";

export const windowCloseDotMeta = {
  component: "WindowCloseDot",
  whenNotToUse: [
    {
      when: "The native window buttons are visible",
      why: "macOS already shows close, minimise and zoom; a second close control confuses people.",
      instead: "nothing: only show it while the sidebar is collapsed and the native buttons are hidden",
    },
  ],
  allowedClasses: [],
  allowedStyles: [],
  example: "<WindowCloseDot onClose={() => window.matrixDesktop?.closeWindow()} />",
} satisfies ComponentMeta;
