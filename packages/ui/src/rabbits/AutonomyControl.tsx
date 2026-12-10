import type { RabbitProfile } from "@matrix-os/contracts/rabbits";
import { RabbitSelect } from "./RabbitSelect.js";

/** Live Figma R.11 level names (shared with Hatch step 4). */
const LEVELS: ReadonlyArray<{ value: RabbitProfile["autonomy"]; label: string; detail: string }> = [
  { value: "ask_all", label: "Ask before everything", detail: "Asks before every change." },
  { value: "ask_risky", label: "Ask before risky", detail: "Merges, pushes to main, spending and outside messages need you." },
  { value: "act_report", label: "Act and report", detail: "Works on its own and tells you after. Pushing to main, spending and saved passwords still ask." },
  { value: "full", label: "Full autonomy", detail: "Never waits for you. Your approval rules still apply." },
];

/** The level names in words, for summaries (R.12 Advanced "Policy"). */
export const AUTONOMY_LEVEL_LABEL: Readonly<Record<RabbitProfile["autonomy"], string>> = Object.fromEntries(LEVELS.map((level) => [level.value, level.label])) as Record<RabbitProfile["autonomy"], string>;

/** Fixed overrides in R.11. Saved path patterns appear after them. */
const OVERRIDES: ReadonlyArray<{ action: string; label: string; threshold?: number }> = [
  { action: "merge_pr", label: "Merge a PR" },
  { action: "push_main", label: "Push to main" },
  { action: "spend_over_daily", label: "Spend over $5 in a day", threshold: 5_000_000 },
  { action: "message_external", label: "Message people outside the team" },
];

const EDIT_PATH_PREFIX = "edit_path:";

function pathOverrideLabel(action: string): string {
  const pattern = action.slice(EDIT_PATH_PREFIX.length);
  return pattern.endsWith("/**") ? `Edit files in ${pattern.slice(0, -2)}` : `Edit files matching ${pattern}`;
}

/**
 * R.11 per-action rules. "Never" is a Deny the gateway enforces before any approval (it refuses the call outright);
 * "Same as level" removes the override. Changing any of it is human-only on the server.
 */
const OVERRIDE_RULES = [
  { value: "default", label: "Same as level" }, { value: "ask", label: "Ask before" }, { value: "allow", label: "Act and report" }, { value: "deny", label: "Never" },
] as const;
const PATH_RULES = OVERRIDE_RULES.filter(({ value }) => value !== "ask");
const SAVED_PATH_ASK_RULES = [...PATH_RULES, { value: "ask", label: "Blocked until file approvals are supported" }] as const;

type OverrideRule = "ask" | "allow" | "deny";

/** One change; the profile hook applies it to the newest saved profile, so quick changes never undo each other. */
export type RabbitAutonomyChange =
  | { kind: "level"; autonomy: RabbitProfile["autonomy"] }
  | { kind: "override"; action: string; rule: OverrideRule | null; thresholdMicroUsd?: number };

/**
 * Live Figma R.11 (3157:107429): four level cards whose dots fill up to the chosen level, what that level means, then
 * the per-action overrides. `heading` is false on the R.11 page, which names the rabbit in its own title.
 */
export function AutonomyControl({ profile, onChange, heading = true }: { profile: RabbitProfile; onChange: (change: RabbitAutonomyChange) => void; heading?: boolean }) {
  const overrides = profile.actionOverrides;
  const pathOverrides = Object.keys(overrides).filter((action) => action.startsWith(EDIT_PATH_PREFIX)).sort();
  const rows: typeof OVERRIDES = [...OVERRIDES, ...pathOverrides.map((action) => ({ action, label: pathOverrideLabel(action) }))];
  const chosen = LEVELS.findIndex((level) => level.value === profile.autonomy);
  const setOverride = (action: string, rule: OverrideRule | null, threshold?: number) =>
    onChange({ kind: "override", action, rule, ...(threshold !== undefined ? { thresholdMicroUsd: threshold } : {}) });
  return (
    <section className="matrix-rabbit-section matrix-rabbit-autonomy" aria-labelledby={heading ? "rabbit-autonomy" : undefined} aria-label={heading ? undefined : "Autonomy"}>
      {heading ? <h2 id="rabbit-autonomy">Autonomy</h2> : null}
      <div className="matrix-rabbit-autonomy-levels" role="radiogroup" aria-label="Autonomy level">
        {LEVELS.map((level, index) => (
          <button key={level.value} type="button" role="radio" aria-checked={profile.autonomy === level.value}
            onClick={() => onChange({ kind: "level", autonomy: level.value })}>
            <span className="matrix-rabbit-autonomy-dot" data-on={index <= chosen || undefined} aria-hidden="true" />
            {level.label}
          </button>
        ))}
      </div>
      <p className="matrix-rabbit-caption">{LEVELS[chosen]?.detail}</p>
      <h3 className="matrix-rabbit-autonomy-overrides-title">Per-action overrides</h3>
      <ul className="matrix-rabbit-overrides">
        {rows.map((entry) => {
          const current = overrides[entry.action]?.rule;
          const pathRules = current === "ask" ? SAVED_PATH_ASK_RULES : PATH_RULES;
          const options = entry.action.startsWith(EDIT_PATH_PREFIX) ? pathRules : OVERRIDE_RULES;
          return (
            <li key={entry.action}>
              <span>{entry.label}</span>
              <RabbitSelect label={entry.label} value={current ?? "default"} options={options}
                onChange={(rule) => setOverride(entry.action, rule === "default" ? null : rule, entry.threshold)} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
