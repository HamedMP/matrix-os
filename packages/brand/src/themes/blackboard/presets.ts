/**
 * The six built-in blackboard themes, ported from the design canvas
 * (`design/system/*.dc.html`, classes `.mx` = Night, `.paper`, `.ember`,
 * `.grove`, `.studio`, `.contrast`; handoff of 2026-12-15).
 *
 * Changed from the design so every theme passes the spec's contrast rules
 * (body text 4.5:1, marks 3:1), each by the smallest step that passes:
 * - `fa` (also the idle status mark) moved toward `tx` in every theme but Contrast.
 * - Paper and Ember `c4` (yellow chart mark) moved toward `tx`.
 * - Paper `ac` #C4553A → #C25439 and Ember `ac` #C8502F → #C24E2E, so white text on accent reads.
 * - Paper `mu` #6B635B → #696159 and Ember `mu` #7A5548 → #785346, for muted text on `s3` badges.
 * - Studio `onac` #FFFFFF → #171717: text on the orange accent is dark, so the orange itself is unchanged.
 */
import type { BlackboardPreset, BlackboardTokens } from "./tokens.js";

/**
 * The composer orb (highlight, core, shade). The design draws the same ember
 * orb in every theme, so it is one constant and an accent override leaves it.
 */
const ORB = { orbhi: "#F6CFA0", orb: "#E8805C", orblo: "#B9503A" } as const;

const night: BlackboardTokens = {
  bg: "#0B0B0A", s1: "#141412", s2: "#1C1B19", s3: "#262522",
  ln: "rgba(255, 255, 255, 0.08)", ln2: "rgba(255, 255, 255, 0.14)",
  tx: "#F2EEE8", mu: "#A39E97", fa: "#65615C",
  ac: "#E8805C", act: "#F2B69E", acs: "rgba(232, 128, 92, 0.16)", ac2: "#E9C46A", onac: "#1A0F0B",
  ok: "#9FD07A", in: "#8FB8DE", li: "#B9A3E3", er: "#EF7A6A",
  glass: "rgba(28, 27, 25, 0.82)", float: "0 24px 64px rgba(0, 0, 0, 0.55)",
  ...ORB,
  c1: "#E8805C", c2: "#8FB8DE", c3: "#9FD07A", c4: "#E9C46A", c5: "#B9A3E3", c6: "#CFCAC3",
};

const paper: BlackboardTokens = {
  bg: "#F6F1EA", s1: "#FFFFFF", s2: "#F0E9DF", s3: "#E7DED2",
  ln: "rgba(42, 38, 34, 0.10)", ln2: "rgba(42, 38, 34, 0.18)",
  tx: "#2A2622", mu: "#696159", fa: "#9A9289",
  ac: "#C25439", act: "#9C3F27", acs: "rgba(196, 85, 58, 0.12)", ac2: "#A8790F", onac: "#FFFFFF",
  ok: "#3F7D3A", in: "#2F6E9E", li: "#6E55B0", er: "#B83A2B",
  glass: "rgba(255, 255, 255, 0.82)", float: "0 20px 50px rgba(80, 50, 30, 0.16)",
  ...ORB,
  c1: "#C4553A", c2: "#2F6E9E", c3: "#4E8A45", c4: "#B98E2D", c5: "#7B62BD", c6: "#8C8379",
};

const ember: BlackboardTokens = {
  bg: "#F2E3D8", s1: "rgba(255, 255, 255, 0.62)", s2: "rgba(255, 255, 255, 0.42)", s3: "rgba(58, 29, 20, 0.08)",
  ln: "rgba(58, 29, 20, 0.10)", ln2: "rgba(58, 29, 20, 0.18)",
  tx: "#3A1D14", mu: "#785346", fa: "#A8877B",
  ac: "#C24E2E", act: "#8F3318", acs: "rgba(200, 80, 47, 0.14)", ac2: "#A86F12", onac: "#FFF8F2",
  ok: "#4D7A36", in: "#3D6C93", li: "#7A55A8", er: "#B3341E",
  glass: "rgba(255, 255, 255, 0.72)", float: "0 20px 50px rgba(120, 60, 40, 0.18)",
  ...ORB,
  c1: "#C8502F", c2: "#3D6C93", c3: "#6E8F3A", c4: "#B7842A", c5: "#8A64B8", c6: "#9C7B6E",
};

const grove: BlackboardTokens = {
  bg: "#0E2219", s1: "#132D22", s2: "#18372A", s3: "#21443A",
  ln: "rgba(244, 247, 237, 0.09)", ln2: "rgba(244, 247, 237, 0.16)",
  tx: "#F4F7ED", mu: "#A9BCAF", fa: "#5E7769",
  ac: "#F1C379", act: "#F6DAAC", acs: "rgba(241, 195, 121, 0.16)", ac2: "#BED77B", onac: "#0E2219",
  ok: "#BED77B", in: "#9DBFD7", li: "#C3B1E6", er: "#E58A6E",
  glass: "rgba(19, 45, 34, 0.86)", float: "0 24px 64px rgba(0, 0, 0, 0.45)",
  ...ORB,
  c1: "#BED77B", c2: "#9DBFD7", c3: "#F1C379", c4: "#E58A6E", c5: "#C3B1E6", c6: "#A9BCAF",
};

const studio: BlackboardTokens = {
  bg: "#F5F5F4", s1: "#FFFFFF", s2: "#F4F4F3", s3: "#EAEAE8",
  ln: "rgba(0, 0, 0, 0.08)", ln2: "rgba(0, 0, 0, 0.15)",
  tx: "#171717", mu: "#636363", fa: "#949494",
  ac: "#E8590C", act: "#A9420A", acs: "rgba(232, 89, 12, 0.10)", ac2: "#B7791F", onac: "#171717",
  ok: "#2F8F63", in: "#2563EB", li: "#7C3AED", er: "#D92D20",
  glass: "rgba(255, 255, 255, 0.9)", float: "0 16px 40px rgba(0, 0, 0, 0.10)",
  ...ORB,
  c1: "#2563EB", c2: "#E8590C", c3: "#2F8F63", c4: "#B7791F", c5: "#7C3AED", c6: "#737373",
};

const contrast: BlackboardTokens = {
  bg: "#000000", s1: "#0A0A0A", s2: "#161616", s3: "#2A2A2A",
  ln: "rgba(255, 255, 255, 0.3)", ln2: "rgba(255, 255, 255, 0.55)",
  tx: "#FFFFFF", mu: "#D6D6D6", fa: "#8F8F8F",
  ac: "#FFB020", act: "#FFD27A", acs: "rgba(255, 176, 32, 0.22)", ac2: "#7CC8FF", onac: "#000000",
  ok: "#6EE7A8", in: "#7CC8FF", li: "#C4B5FD", er: "#FF8A80",
  glass: "rgba(12, 12, 12, 0.94)", float: "0 0 0 2px #FFFFFF",
  ...ORB,
  c1: "#FFB020", c2: "#7CC8FF", c3: "#6EE7A8", c4: "#FF8A80", c5: "#C4B5FD", c6: "#FFFFFF",
};

export const BLACKBOARD_THEME_TOKENS: Readonly<Record<BlackboardPreset, Readonly<BlackboardTokens>>> = Object.freeze({
  night, studio, paper, ember, grove, contrast,
});
