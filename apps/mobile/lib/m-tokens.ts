// The Mobile collection of the Studio v2 Figma variables (M0 header `3210:190590`).
// Plain data: colours come from the theme (`theme.v2.colors`), so dark mode is
// a token mode switch, never a second set of components (spec 2794 MB-F7).
export const mTokens = {
  touch: 44,
  margin: 16,
  sheetRadius: 20,
  cardRadius: 14,
  cardWidth: 148,
  cardHeight: 92,
  rowMinHeight: 60,
  tabBadgeCap: 99,
  /** Skeletons appear only after this delay, never before (MB-F3). */
  skeletonDelayMs: 150,
} as const;
