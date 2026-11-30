import type { CSSProperties } from "react";
import { productScales } from "@matrix-os/brand/tokens";

export { focusRing, primaryButtonClass, secondaryButtonClass, tone } from "../project-board/board-style.js";

const HUES = ["green", "teal", "gold", "coral", "blue"] as const;
const STEPS = [100, 300, 800] as const;

/** Brand hues for avatars and the first-run illustration, as `--ct-<hue>-<step>` on the Control Tower root. */
export const brandHueVars: CSSProperties = Object.freeze(Object.fromEntries([
  ...HUES.flatMap((hue) => STEPS.map((step) => [`--ct-${hue}-${step}`, productScales[hue][step]])),
  ["--ct-gold", productScales.gold[300]],
]) as CSSProperties);

export const panelStyle: CSSProperties = {
  borderColor: "var(--border-subtle, var(--border))",
  background: "var(--bg-surface, var(--card))",
};

/** The hire flow and new-task dialogs: the shared Dialog surface on the theme's raised background. */
export const dialogStyle: CSSProperties = {
  background: "var(--bg-overlay, var(--popover, var(--matrix-card)))", color: "var(--text-primary, var(--foreground))",
  borderRadius: 24, padding: 0, border: "1px solid var(--border-subtle, var(--border))", maxWidth: "none", width: "auto",
};

export const fieldClass = "ct-field";
