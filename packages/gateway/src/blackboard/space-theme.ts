/**
 * The contrast rule on space changes (spec 2797 → Themes; Design rules →
 * Contrast). The gateway resolves the theme and checks every text and mark
 * pair before saving. A failing theme is kept only with an owner override of
 * the contrast rule, and then always with a readability warning:
 *
 * - From a compose turn, the override must carry that turn's id and the
 *   owner's own words in the turn must ask for low contrast
 *   (`requestedOverrides`). An override kept from an earlier save stays valid
 *   only while the theme is unchanged.
 * - From the owner's own edit (`PATCH /space`), the override is the owner's
 *   explicit choice and needs no turn.
 */
import { resolveBlackboardTheme } from "@matrix-os/blocks/theme-check";
import type { Theme } from "@matrix-os/contracts/blackboard";
import { requestedOverrides } from "./compose-overrides.js";
import type { ValidationIssue } from "./repository-errors.js";

export const READABILITY_WARNING = "Some text in this theme may be hard to read.";

export type ThemeCheck = { ok: true; warning: string | null } | { ok: false; issues: ValidationIssue[] };

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted((value as Record<string, unknown>)[key])]));
}

/** The theme's looks, without its override, in a stable form. */
function looks(theme: Theme): string {
  const { override: _override, ...rest } = theme;
  return JSON.stringify(sorted(rest));
}

/** Ok when the theme is readable, or fails only where the owner set the contrast rule aside (then with a warning). */
export function checkSpaceTheme(theme: Theme, options: { before?: Theme | null; turn?: { id: string; text: string } } = {}): ThemeCheck {
  const failing = resolveBlackboardTheme(theme).issues;
  if (failing.length === 0) return { ok: true, warning: null };
  const override = theme.override?.find((entry) => entry.rule === "contrast");
  const pairs = failing.slice(0, 3).map((issue) => `${issue.pair} is ${issue.ratio}:1, needs ${issue.required}:1`).join("; ");
  const refuse = (message: string): ThemeCheck => ({ ok: false, issues: [{ rule: "contrast", message: `${message} (${pairs})` }] });
  if (!override) return refuse("The theme's text is too faint to read");
  if (!options.turn) return { ok: true, warning: READABILITY_WARNING };
  const unchanged = options.before && looks(options.before) === looks(theme)
    && options.before.override?.some((entry) => entry.rule === "contrast" && entry.turnId === override.turnId);
  if (unchanged) return { ok: true, warning: READABILITY_WARNING };
  if (override.turnId !== options.turn.id) return refuse("A contrast override must carry this turn's id");
  if (!requestedOverrides(options.turn.text).has("contrast")) return refuse("The owner did not ask to set aside the contrast rule");
  return { ok: true, warning: READABILITY_WARNING };
}
