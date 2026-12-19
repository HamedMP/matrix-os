import { LIVE_CONTROL_ACTION_SPEEDS, LIVE_CONTROL_INSTRUCTIONS_MAX, type LiveControlActionSpeed, type LiveControlSettings } from "@matrix-os/contracts/live-control";
import { Button } from "../Button.js";
import type { LiveControlSettingsClient } from "./settings-client.js";
import { useLiveControlSettings, type LiveControlSettingsStatus } from "./use-live-control-settings.js";

const SPEED_COPY: Record<LiveControlActionSpeed, { label: string; hint: string }> = {
  deliberate: { label: "Deliberate", hint: "A clear pause before each step, easy to follow." },
  balanced: { label: "Balanced", hint: "A short pause before each step." },
  fast: { label: "Fast", hint: "No pause. Steps run as soon as they are decided." },
};
const STATUS_COPY: Record<LiveControlSettingsStatus, string> = {
  loading: "", ready: "", saving: "", saved: "Saved.", error: "Could not save. Try again.",
  conflict: "These settings changed in another window. Reload to see them, then save again.",
};

function LiveControlSettingsFields({ draft, onChange }: { draft: LiveControlSettings; onChange(next: LiveControlSettings): void }) {
  return (
    <>
      <fieldset className="mlc-settings-group">
        <legend className="mlc-settings-label">Action speed</legend>
        {LIVE_CONTROL_ACTION_SPEEDS.map((speed) => (
          <label key={speed} className="mlc-settings-option">
            <input type="radio" name="live-control-action-speed" value={speed} checked={draft.actionSpeed === speed}
              onChange={() => onChange({ ...draft, actionSpeed: speed })} />
            <span><strong>{SPEED_COPY[speed].label}</strong><span className="mlc-settings-hint">{SPEED_COPY[speed].hint}</span></span>
          </label>
        ))}
      </fieldset>

      <label className="mlc-settings-option">
        <input type="checkbox" checked={draft.voiceReplies} onChange={(event) => onChange({ ...draft, voiceReplies: event.target.checked })} />
        <span><strong>Spoken replies</strong><span className="mlc-settings-hint">Matrix also answers out loud. Written replies always show.</span></span>
      </label>

      <label className="mlc-settings-group">
        <span className="mlc-settings-label">Standing instructions</span>
        <textarea className="mlc-settings-textarea" rows={4} maxLength={LIVE_CONTROL_INSTRUCTIONS_MAX} value={draft.instructions}
          placeholder="For example: use Apple Mail for email." onChange={(event) => onChange({ ...draft, instructions: event.target.value })} />
        <span className="mlc-settings-hint">Followed in every session. They apply from the next session you start.</span>
      </label>
    </>
  );
}

function LiveControlSettingsUnavailable({ failed, onRetry }: { failed: boolean; onRetry(): void }) {
  return (
    <div className="mlc-settings">
      <p className="mlc-settings-note" role={failed ? "alert" : "status"}>{failed ? "Live Control settings could not be loaded." : "Loading…"}</p>
      {failed ? <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button> : null}
    </div>
  );
}

/** The Live Control settings section, shared by the web shell and Electron Desktop. */
export function LiveControlSettingsPanel({ client }: { client: LiveControlSettingsClient }) {
  const settings = useLiveControlSettings(client);
  const { draft, saved, status } = settings;
  if (!draft || !saved) return <LiveControlSettingsUnavailable failed={status === "error"} onRetry={settings.reload} />;
  const dirty = draft.actionSpeed !== saved.actionSpeed || draft.voiceReplies !== saved.voiceReplies || draft.instructions !== saved.instructions;
  return (
    <div className="mlc-settings">
      <LiveControlSettingsFields draft={draft} onChange={settings.setDraft} />
      <div className="mlc-settings-actions">
        <span className="mlc-settings-note" role="status">{STATUS_COPY[status]}</span>
        {status === "conflict" ? <Button variant="secondary" size="sm" onClick={settings.reload}>Reload</Button> : null}
        <Button variant="primary" size="sm" disabled={!dirty || status === "saving"} onClick={settings.save}>{status === "saving" ? "Saving…" : "Save"}</Button>
      </div>
    </div>
  );
}
