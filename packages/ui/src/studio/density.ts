import { createRootPreference } from "./root-preference.js";

/**
 * Settings › Appearance › Layout › Density (Figma 3g.13, 3050:12963). Figma draws Studio at Compact, so
 * Compact is the default and leaves the root unmarked: the Figma size tokens apply as generated. A
 * roomier density sets `data-studio-density` on <html>, and studio.css overrides the size tokens.
 */
export const STUDIO_DENSITIES = [
  { id: "compact", label: "Compact" },
  { id: "comfortable", label: "Comfortable" },
  { id: "spacious", label: "Spacious" },
] as const;

export type StudioDensity = (typeof STUDIO_DENSITIES)[number]["id"];
export const DEFAULT_STUDIO_DENSITY: StudioDensity = STUDIO_DENSITIES[0].id;

// swarm-stub: herdr-parity's owner UI config (~/system/ui, owner-global) replaces the local fallback.
const density = createRootPreference<StudioDensity>({
  name: "density",
  storageKey: "matrix.studio.density",
  attribute: "data-studio-density",
  ids: STUDIO_DENSITIES.map((option) => option.id),
  defaultId: DEFAULT_STUDIO_DENSITY,
});

/** The owner's density and its setter; every view re-renders when it changes, here or in another window. */
export const useStudioDensity = density.use;
export const setStudioDensity = density.set;
/** Marks the root for a roomier density; the default leaves it unmarked so Figma's tokens apply. */
export const applyStudioDensity = density.apply;
export const resetStudioDensityForTests = density.resetForTests;
