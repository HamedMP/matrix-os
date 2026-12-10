import { createRootPreference } from "./root-preference.js";

/**
 * Settings › Appearance › Layout › Text size (Figma 3g.13, 3050:12963 shows "13 px"). 13 px is Figma's body
 * size and leaves the root unmarked. Another size sets `data-studio-text-size` on <html>, and studio.css
 * moves every Studio text style (size and line height) by the difference.
 */
export const STUDIO_TEXT_SIZES = [
  { id: "12", label: "12 px" },
  { id: "13", label: "13 px" },
  { id: "14", label: "14 px" },
  { id: "15", label: "15 px" },
  { id: "16", label: "16 px" },
] as const;

export type StudioTextSize = (typeof STUDIO_TEXT_SIZES)[number]["id"];
export const DEFAULT_STUDIO_TEXT_SIZE: StudioTextSize = "13";

// swarm-stub: herdr-parity's owner UI config (~/system/ui, owner-global) replaces the local fallback.
const textSize = createRootPreference<StudioTextSize>({
  name: "text-size",
  storageKey: "matrix.studio.text-size",
  attribute: "data-studio-text-size",
  ids: STUDIO_TEXT_SIZES.map((option) => option.id),
  defaultId: DEFAULT_STUDIO_TEXT_SIZE,
});

export const useStudioTextSize = textSize.use;
export const setStudioTextSize = textSize.set;
export const applyStudioTextSize = textSize.apply;
export const resetStudioTextSizeForTests = textSize.resetForTests;
