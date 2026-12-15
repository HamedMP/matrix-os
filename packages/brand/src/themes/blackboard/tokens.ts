/**
 * Blackboard theme tokens (spec 2797 → Themes). Blocks read only these, as
 * CSS variables (`--bg`, `--tx`, `--c1`...), never hex values of their own.
 */
export const BLACKBOARD_COLOR_TOKENS = [
  "bg", "s1", "s2", "s3", "ln", "ln2",
  "tx", "mu", "fa",
  "ac", "act", "acs", "ac2", "onac",
  "ok", "in", "li", "er",
  "glass", "float",
  "orbhi", "orb", "orblo",
  "c1", "c2", "c3", "c4", "c5", "c6",
] as const;
export type BlackboardColorToken = (typeof BLACKBOARD_COLOR_TOKENS)[number];
export type BlackboardTokens = Record<BlackboardColorToken, string>;

export const BLACKBOARD_SCALE_TOKENS = ["r1", "r2", "r3", "r4", "space", "motion", "font", "ground"] as const;
export const BLACKBOARD_TOKEN_NAMES = [...BLACKBOARD_COLOR_TOKENS, ...BLACKBOARD_SCALE_TOKENS] as const;

export const BLACKBOARD_PRESETS = ["night", "studio", "paper", "ember", "grove", "contrast"] as const;
export type BlackboardPreset = (typeof BLACKBOARD_PRESETS)[number];

/** The five status states are fixed (spec → Component registry); words and colours are tokens. */
export const BLACKBOARD_STATUS_STATES = ["working", "needs-you", "done", "failed", "idle"] as const;
export type BlackboardStatusState = (typeof BLACKBOARD_STATUS_STATES)[number];

export const STATUS_TOKEN: Record<BlackboardStatusState, BlackboardColorToken> = {
  working: "in",
  "needs-you": "ac",
  done: "ok",
  failed: "er",
  idle: "fa",
};

export const DEFAULT_STATUS_WORDS: Record<BlackboardStatusState, string> = {
  working: "working",
  "needs-you": "needs you",
  done: "done",
  failed: "failed",
  idle: "idle",
};

export const RADIUS_SCALES = {
  sharp: ["4px", "6px", "10px", "14px"],
  soft: ["8px", "14px", "22px", "32px"],
  round: ["12px", "20px", "28px", "40px"],
} as const;
export type BlackboardRadius = keyof typeof RADIUS_SCALES;

export const DENSITY_SPACE = { compact: "6px", calm: "8px", airy: "10px" } as const;
export type BlackboardDensity = keyof typeof DENSITY_SPACE;

export const MOTION_DURATION = { none: "0ms", calm: "180ms", lively: "260ms" } as const;
export type BlackboardMotion = keyof typeof MOTION_DURATION;

export const TYPE_FAMILY = {
  sans: "Geist, system-ui, sans-serif",
  serif: "Newsreader, Georgia, serif",
  mono: "\"Geist Mono\", ui-monospace, monospace",
  rounded: "ui-rounded, \"SF Pro Rounded\", system-ui, sans-serif",
} as const;
export type BlackboardType = keyof typeof TYPE_FAMILY;

export const GROUNDS = ["flat", "grain", "glow"] as const;
export type BlackboardGround = (typeof GROUNDS)[number];
