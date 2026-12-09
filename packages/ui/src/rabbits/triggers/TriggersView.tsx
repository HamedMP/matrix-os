import { CalendarClock, GitBranch, Hash, Link2, Mail, Plus, RefreshCw, Copy, ListChecks, type LucideIcon } from "lucide-react";

/** One trigger row (34.6). `detail` is display text built by the owner of the data, never raw secrets or full URLs. */
export interface RabbitTriggerRow {
  id: string;
  kind: "github" | "linear" | "slack" | "gmail" | "webhook" | "schedule";
  title: string;
  detail: string;
  enabled: boolean;
}

export interface RabbitTriggerRun { id: string; at: string; title: string; detail: string; ok: boolean }

const ICON: Record<RabbitTriggerRow["kind"], LucideIcon> = {
  github: GitBranch, linear: ListChecks, slack: Hash, gmail: Mail, webhook: Link2, schedule: CalendarClock,
};

/**
 * 34.6 Triggers and schedule (live Figma 3147:90009). Presentational skeleton: rows, switches and Test buttons, the
 * webhook key actions when a webhook exists, and the run history. Data and actions come from the host.
 */
export function TriggersView({ name, triggers, runs, nextRun, onToggle, onTest, onAdd, onRotateKey, onCopyUrl }: {
  name: string;
  triggers: readonly RabbitTriggerRow[];
  runs: readonly RabbitTriggerRun[];
  nextRun?: string;
  /** Omitted while there is no endpoint to pause a trigger: the switch then shows the state read-only. */
  onToggle?: (id: string, enabled: boolean) => void;
  onTest?: (id: string) => void;
  onAdd?: () => void;
  onRotateKey?: () => void;
  onCopyUrl?: () => void;
}) {
  const hasWebhook = triggers.some((trigger) => trigger.kind === "webhook");
  return (
    <div className="matrix-rabbit-triggers" aria-label={`${name} triggers`}>
      <section className="matrix-rabbit-triggers-main" aria-labelledby="rabbit-triggers-title">
        <header>
          <h2 id="rabbit-triggers-title">Triggers and schedule</h2>
          {onAdd ? <button type="button" className="matrix-rabbit-back" onClick={onAdd}><Plus aria-hidden="true" size={13} />Add trigger</button> : null}
        </header>
        {triggers.length === 0 ? <p className="matrix-rabbit-empty-line">No triggers yet. Add a schedule or connect an app event to start it.</p> : (
          <ul className="matrix-rabbit-trigger-list">
            {triggers.map((trigger) => {
              const Icon = ICON[trigger.kind];
              return (
                <li key={trigger.id}>
                  <Icon aria-hidden="true" size={18} />
                  <span className="matrix-rabbit-trigger-copy"><strong>{trigger.title}</strong><span className="matrix-rabbit-caption">{trigger.detail}</span></span>
                  {onTest ? <button type="button" className="matrix-rabbit-trigger-test" aria-label={`Test ${trigger.title}`} onClick={() => onTest(trigger.id)}>Test</button> : <span />}
                  <button type="button" role="switch" aria-checked={trigger.enabled} aria-label={trigger.title} className="matrix-rabbit-switch"
                    disabled={!onToggle} onClick={onToggle ? () => onToggle(trigger.id, !trigger.enabled) : undefined}><span aria-hidden="true" /></button>
                </li>
              );
            })}
          </ul>
        )}
        {hasWebhook && (onRotateKey || onCopyUrl) ? (
          <div className="matrix-rabbit-webhook-key">
            <span>Webhook key</span>
            {onRotateKey ? <button type="button" className="matrix-rabbit-back" onClick={onRotateKey}><RefreshCw aria-hidden="true" size={13} />Rotate key</button> : null}
            {onCopyUrl ? <button type="button" className="matrix-rabbit-back" onClick={onCopyUrl}><Copy aria-hidden="true" size={13} />Copy URL</button> : null}
          </div>
        ) : null}
      </section>
      <section className="matrix-rabbit-triggers-history" aria-label="Run history">
        <h2>Run history</h2>
        {nextRun ? <p className="matrix-rabbit-caption">Next run: {nextRun}</p> : null}
        {runs.length === 0 ? <p className="matrix-rabbit-empty-line">No runs yet.</p> : (
          <ul>
            {runs.map((run) => (
              <li key={run.id}>
                <span className="matrix-rabbit-trigger-run-head"><code>{run.at}</code><strong>{run.title}</strong>
                  <span className="matrix-rabbit-pill" data-tone={run.ok ? "ok" : "failed"}>{run.ok ? "OK" : "Failed"}</span></span>
                <span className="matrix-rabbit-caption">{run.detail}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
