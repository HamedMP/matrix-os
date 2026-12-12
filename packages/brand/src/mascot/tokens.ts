/**
 * Mascot colour tokens from Figma 76-F "Style guide" (3161:110034) and the flat
 * set 76-C (3158:152576). This is the only mascot file that may hold hex values.
 */
export const MASCOT_FUR_COLOURS = [
  "cream", "sky", "gold", "coral", "leaf", "lilac", "tangerine", "teal",
  "plum", "sage", "dusty_pink", "navy", "mint", "terracotta", "cocoa",
] as const;
export type MascotFurColour = (typeof MASCOT_FUR_COLOURS)[number];

export const mascotFur: Record<MascotFurColour, string> = {
  cream: "#F3EFE2",
  sky: "#7FB6E8",
  gold: "#F1C379",
  coral: "#E8826A",
  leaf: "#A9CF5B",
  lilac: "#B9A3E3",
  tangerine: "#F39A3D",
  teal: "#3FB8A8",
  plum: "#C2569B",
  sage: "#A8BC9A",
  dusty_pink: "#D9A3A8",
  navy: "#34477A",
  mint: "#9FD6B8",
  terracotta: "#C8643F",
  cocoa: "#8A6650",
};

/** Accents, stage and the fixed part colours drawn in the flat parts. */
export const mascotAccent = {
  ink: "#0D0C0C",
  forest: "#0E3422",
  forestLight: "#174D34",
  screenGlow: "#BED77B",
  noseCoral: "#D06E53",
  coralDeep: "#B4553D",
  charcoal: "#2C2C2C",
  beanieDark: "#3A3A3A",
  beanieMid: "#5A5A5A",
  pompom: "#E8826A",
  cushion: "#F39A3D",
  scarf: "#E0A93B",
  scarfDeep: "#C98F25",
  glowGold: "#F1C379",
  stageLight: "#EEEEE2",
  stageDark: "#0D0C0C",
  offlineFur: "#8A8A8A",
  offlineTail: "#B5B5B5",
  tail: "#FFFFFF",
} as const;

/** Inner ear is ink at 18% (76-C parts note). */
export const MASCOT_INNER_EAR_OPACITY = 0.18;

/** Status badge tokens on the flat rabbit: working amber, needs-you orange, done green. */
export const mascotBadge = {
  working: "#F59E0B",
  needs_you: "#FB923C",
  done: "#34D399",
} as const;
