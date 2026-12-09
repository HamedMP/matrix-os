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

/** The overrides R.11 draws; any action class can be overridden through the API. */
const OVERRIDES: ReadonlyArray<{ action: string; label: string; threshold?: number }> = [
  { action: "merge_pr", label: "Merge a PR" },
  { action: "push_main", label: "Push to main" },
  { action: "spend_over_daily", label: "Spend over $5 in a day", threshold: 5_000_000 },
  { action: "message_external", label: "Message people outside the team" },
];

/**
 * R.11 per-action rules. "Never" is a Deny the gateway enforces before any approval (it refuses the call outright);
 * "Same as level" removes the override. Changing any of it is human-only on the server.
 */
const OVERRIDE_RULES = [
  { value: "default", label: "Same as level" }, { value: "ask", label: "Ask before" }, { value: "allow", label: "Act and report" }, { value: "deny", label: "Never" },
] as const;

type OverrideRule = "ask" | "allow" | "deny";

/** One change; the profile hook applies it to the newest saved profile, so quick changes never undo each other. */
export type RabbitAutonomyChange =
  | { kind: "level"; autonomy: RabbitProfile["autonomy"] }
  | { kind: "override"; action: string; rule: OverrideRule | null; thresholdMicroUsd?: number };

export function AutonomyControl({ profile, onChange }: { profile: RabbitProfile; onChange: (change: RabbitAutonomyChange) => void }) {
  const overrides = profile.actionOverrides;
  const setOverride = (action: string, rule: OverrideRule | null, threshold?: number) =>
    onChange({ kind: "override", action, rule, ...(threshold !== undefined ? { thresholdMicroUsd: threshold } : {}) });
  return (
    <section className="matrix-rabbit-section" aria-labelledby="rabbit-autonomy">
      <h2 id="rabbit-autonomy">Autonomy</h2>
      <div className="matrix-hatch-options" role="radiogroup" aria-label="Autonomy level">
        {LEVELS.map((level) => (
          <button key={level.value} type="button" role="radio" aria-checked={profile.autonomy === level.value}
            onClick={() => onChange({ kind: "level", autonomy: level.value })}>{level.label}</button>
        ))}
      </div>
      <p className="matrix-rabbit-caption">{LEVELS.find((level) => level.value === profile.autonomy)?.detail}</p>
      <ul className="matrix-rabbit-overrides">
        {OVERRIDES.map((entry) => {
          const current = overrides[entry.action]?.rule;
          return (
            <li key={entry.action}>
              <span>{entry.label}</span>
              <RabbitSelect label={entry.label} value={current ?? "default"} options={OVERRIDE_RULES}
                onChange={(rule) => setOverride(entry.action, rule === "default" ? null : rule, entry.threshold)} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
