/**
 * Resolves a blackboard theme (preset plus owner overrides) to CSS variables
 * and checks contrast (spec 2797 → Themes, Design rules). A failing pair is
 * returned as an issue; whether it is refused or kept as an owner's taste
 * override is the validator's call, not this function's.
 */
import { composite, mixHex, parseColor, ratio, withAlpha, type Rgb } from "./color.js";
import { BLACKBOARD_THEME_TOKENS } from "./presets.js";
import {
  BLACKBOARD_STATUS_STATES,
  DEFAULT_STATUS_WORDS,
  DENSITY_SPACE,
  MOTION_DURATION,
  RADIUS_SCALES,
  STATUS_TOKEN,
  TYPE_FAMILY,
  type BlackboardColorToken,
  type BlackboardDensity,
  type BlackboardGround,
  type BlackboardMotion,
  type BlackboardPreset,
  type BlackboardRadius,
  type BlackboardStatusState,
  type BlackboardTokens,
  type BlackboardType,
} from "./tokens.js";

/** Structurally the `ThemeSchema` from `@matrix-os/contracts/blackboard`. */
export interface BlackboardThemeInput {
  preset: BlackboardPreset;
  overrides?: {
    accent?: string;
    radius?: BlackboardRadius;
    density?: BlackboardDensity;
    type?: BlackboardType;
    ground?: BlackboardGround;
    motion?: BlackboardMotion;
  };
  status?: {
    words?: Partial<Record<BlackboardStatusState, string>>;
    colors?: Partial<Record<BlackboardStatusState, string>>;
  };
}

export interface ContrastIssue {
  pair: string;
  ratio: number;
  required: number;
}

export interface ResolvedBlackboardTheme {
  tokens: BlackboardTokens;
  vars: Record<`--${string}`, string>;
  statusWords: Record<BlackboardStatusState, string>;
  issues: ContrastIssue[];
}

type Surface = "bg" | "s1" | "s3" | "acs-on-s1" | "ac";

/** Text pairs need 4.5:1, marks 3:1 (WCAG AA, as the spec asks). */
const CONTRAST_PAIRS: ReadonlyArray<[BlackboardColorToken, Surface, number]> = [
  ["tx", "bg", 4.5], ["tx", "s1", 4.5], ["tx", "s3", 4.5],
  ["mu", "bg", 4.5], ["mu", "s1", 4.5], ["mu", "s3", 4.5],
  ["onac", "ac", 4.5], ["act", "acs-on-s1", 4.5],
  ["fa", "s1", 3], ["ac", "s1", 3], ["ok", "s1", 3], ["in", "s1", 3], ["er", "s1", 3],
  ["c1", "s1", 3], ["c2", "s1", 3], ["c3", "s1", 3], ["c4", "s1", 3], ["c5", "s1", 3], ["c6", "s1", 3],
];

const BLACK: Rgb = [0, 0, 0];

/** Every pair below its required ratio. A colour that cannot be parsed fails its pair. */
export function checkBlackboardContrast(tokens: BlackboardTokens): ContrastIssue[] {
  const solid = (value: string, base: Rgb): Rgb | null => {
    const parsed = parseColor(value);
    return parsed ? composite(parsed, base) : null;
  };
  const bg = solid(tokens.bg, BLACK);
  const s1 = bg && solid(tokens.s1, bg);
  const surfaces: Record<Surface, Rgb | null> = {
    bg,
    s1,
    s3: bg && solid(tokens.s3, bg),
    "acs-on-s1": s1 && solid(tokens.acs, s1),
    ac: bg && solid(tokens.ac, bg),
  };
  const issues: ContrastIssue[] = [];
  for (const [token, surface, required] of CONTRAST_PAIRS) {
    const base = surfaces[surface];
    const fg = bg && solid(tokens[token], bg);
    const value = base && fg ? ratio(fg, base) : 0;
    if (value < required) issues.push({ pair: `${token}/${surface}`, ratio: Math.round(value * 100) / 100, required });
  }
  return issues;
}

export function resolveBlackboardTheme(input: BlackboardThemeInput): ResolvedBlackboardTheme {
  const tokens: BlackboardTokens = { ...BLACKBOARD_THEME_TOKENS[input.preset] };
  const overrides = input.overrides ?? {};
  if (overrides.accent) {
    tokens.ac = overrides.accent;
    tokens.acs = withAlpha(overrides.accent, 0.16);
    tokens.act = mixHex(overrides.accent, tokens.tx, 0.35);
  }

  const vars: Record<`--${string}`, string> = {};
  for (const [name, value] of Object.entries(tokens)) vars[`--${name}`] = value;
  const radii = RADIUS_SCALES[overrides.radius ?? "soft"];
  radii.forEach((value, index) => {
    vars[`--r${index + 1}`] = value;
  });
  vars["--space"] = DENSITY_SPACE[overrides.density ?? "calm"];
  vars["--motion"] = MOTION_DURATION[overrides.motion ?? "calm"];
  vars["--font"] = TYPE_FAMILY[overrides.type ?? "sans"];
  vars["--ground"] = overrides.ground ?? "flat";

  const statusWords = { ...DEFAULT_STATUS_WORDS };
  for (const state of BLACKBOARD_STATUS_STATES) {
    const word = input.status?.words?.[state];
    if (word) statusWords[state] = word;
    vars[`--status-${state}`] = input.status?.colors?.[state] ?? tokens[STATUS_TOKEN[state]];
  }

  return { tokens, vars, statusWords, issues: checkBlackboardContrast(tokens) };
}
