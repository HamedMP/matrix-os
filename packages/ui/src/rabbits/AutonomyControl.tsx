import type { RabbitProfile } from "@matrix-os/contracts/rabbits";

const LEVELS: ReadonlyArray<{ value: RabbitProfile["autonomy"]; label: string; detail: string }> = [
  { value: "ask_all", label: "Ask me first", detail: "Asks before every change." },
  { value: "ask_risky", label: "Ask before risky steps", detail: "Merges, pushes to main, spending and outside messages need you." },
  { value: "act_report", label: "Act and report", detail: "Works on its own and tells you after. Pushing to main, spending and saved passwords still ask." },
  { value: "full", label: "Full autonomy", detail: "Never waits for you. Your approval rules still apply." },
];

/** The overrides R.11 draws; any action class can be overridden through the API. */
const OVERRIDES: ReadonlyArray<{ action: string; label: string; threshold?: number }> = [
  { action: "merge_pr", label: "Merge a pull request" },
  { action: "push_main", label: "Push to main" },
  { action: "spend_over_daily", label: "Spend over $5 in a day", threshold: 5_000_000 },
  { action: "message_external", label: "Message people outside" },
];

/** R.11 Autonomy: four levels plus per-action Ask/Allow. Changing it is human-only on the server. */
export function AutonomyControl({ profile, onChange }: {
  profile: RabbitProfile;
  onChange: (autonomy: RabbitProfile["autonomy"], overrides: RabbitProfile["actionOverrides"]) => void;
}) {
  const overrides = profile.actionOverrides;
  const setOverride = (action: string, rule: "ask" | "allow" | null, threshold?: number) => {
    const next = { ...overrides };
    if (rule === null) delete next[action];
    else next[action] = { rule, ...(threshold !== undefined ? { thresholdMicroUsd: threshold } : {}) };
    onChange(profile.autonomy, next);
  };
  return (
    <section className="matrix-rabbit-section" aria-labelledby="rabbit-autonomy">
      <h2 id="rabbit-autonomy">Autonomy</h2>
      <div className="matrix-hatch-options" role="radiogroup" aria-label="Autonomy level">
        {LEVELS.map((level) => (
          <button key={level.value} type="button" role="radio" aria-checked={profile.autonomy === level.value}
            onClick={() => onChange(level.value, overrides)}>{level.label}</button>
        ))}
      </div>
      <p className="matrix-rabbit-caption">{LEVELS.find((level) => level.value === profile.autonomy)?.detail}</p>
      <ul className="matrix-rabbit-overrides">
        {OVERRIDES.map((entry) => {
          const current = overrides[entry.action]?.rule;
          return (
            <li key={entry.action}>
              <span>{entry.label}</span>
              <select aria-label={entry.label} value={current ?? "default"}
                onChange={(event) => setOverride(entry.action, event.target.value === "default" ? null : (event.target.value as "ask" | "allow"), entry.threshold)}>
                <option value="default">Use level</option>
                <option value="ask">Ask</option>
                <option value="allow">Allow</option>
              </select>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
