import { useCallback, useEffect, useState } from "react";
import { X } from "lucide-react";
import { RETENTION_BOUNDS, type DiscoverySettings, type PrivacyOverview } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";

const AUDIO_DAYS = [1, 7, 14, 30, 60, 90] as const;
const SCREENSHOT_DAYS = [7, 30, 90, 180, 365] as const;

/** 78.33 Privacy, consent, retention: privacy first; locked protections shown as locked. */
export function PrivacySettings({ client }: { client: DiscoveryClient }) {
  const [overview, setOverview] = useState<PrivacyOverview | null>(null);
  const [draft, setDraft] = useState<Omit<DiscoverySettings, "revision"> | null>(null);
  const [app, setApp] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await client.privacy.get(signal);
      setOverview(next);
      const { revision: _revision, ...settings } = next.settings;
      setDraft(settings);
    } catch (cause: unknown) {
      if (!signal?.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
  }, [client]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (!overview || !draft) return error ? <p className="mdisc-error" role="alert">{error}</p> : null;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.privacy.updateSettings(overview.settings.revision, draft);
      setNotice("Saved");
      await load();
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const set = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch });
  return (
    <section className="mdisc-card mdisc-settings" aria-labelledby="mdisc-privacy-title">
      <h3 id="mdisc-privacy-title">Privacy, consent and retention</h3>
      <label className="mdisc-switch-row"><span><strong>People review their transcript before sharing</strong><small className="mdisc-muted">Always on.</small></span><input type="checkbox" role="switch" checked disabled /></label>
      <label className="mdisc-switch-row"><span><strong>Blur typed text in captures</strong><small className="mdisc-muted">Always on.</small></span><input type="checkbox" role="switch" checked disabled /></label>
      <label className="mdisc-switch-row">
        <span><strong>Hide names by default</strong><small className="mdisc-muted">Off only adds a “show my name” choice to the consent card. A name is never shown without consent.</small></span>
        <input type="checkbox" role="switch" checked={draft.hideNamesByDefault} onChange={(e) => set({ hideNamesByDefault: e.target.checked })} />
      </label>
      <label className="mdisc-switch-row">
        <span><strong>Email codes for outside respondents</strong><small className="mdisc-muted">People without a Matrix account verify their email before answering.</small></span>
        <input type="checkbox" role="switch" checked={draft.emailCodesForOutsiders} onChange={(e) => set({ emailCodesForOutsiders: e.target.checked })} />
      </label>
      <div className="mdisc-two">
        <label className="mdisc-field"><span>Keep interview audio</span>
          <select value={draft.retention.audioDays} onChange={(e) => set({ retention: { ...draft.retention, audioDays: Number(e.target.value) } })}>
            {AUDIO_DAYS.filter((d) => d >= RETENTION_BOUNDS.audioDays.min && d <= RETENTION_BOUNDS.audioDays.max).map((d) => <option key={d} value={d}>{d} {d === 1 ? "day" : "days"}</option>)}
          </select>
        </label>
        <label className="mdisc-field"><span>Keep capture screenshots, then steps only</span>
          <select value={draft.retention.screenshotDays} onChange={(e) => set({ retention: { ...draft.retention, screenshotDays: Number(e.target.value) } })}>
            {SCREENSHOT_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}
          </select>
        </label>
      </div>
      <div className="mdisc-field">
        <span>Never record these apps</span>
        <div className="mdisc-chips">
          {draft.neverRecordApps.map((name) => (
            <span key={name} className="mdisc-chip">{name}<button type="button" className="mdisc-icon" aria-label={`Remove ${name}`} onClick={() => set({ neverRecordApps: draft.neverRecordApps.filter((a) => a !== name) })}><X size={12} /></button></span>
          ))}
        </div>
        <form className="mdisc-inline-add" onSubmit={(e) => { e.preventDefault(); if (app.trim() && !draft.neverRecordApps.includes(app.trim()) && draft.neverRecordApps.length < RETENTION_BOUNDS.neverRecordAppsMax) set({ neverRecordApps: [...draft.neverRecordApps, app.trim()] }); setApp(""); }}>
          <input aria-label="App to never record" value={app} maxLength={120} placeholder="Payroll" onChange={(e) => setApp(e.target.value)} />
          <button type="submit" className="mdisc-button" disabled={!app.trim()}>Add</button>
        </form>
      </div>
      <p className="mdisc-muted">Consent record: {overview.consents.agreed} agreed · {overview.consents.declined} declined · {overview.consents.withdrawn} withdrew later.</p>
      <p className="mdisc-muted">Where data lives: {overview.dataLocation}. Voice and text go to the voice service only during a call; nothing is used for training.</p>
      <div className="mdisc-review-actions">
        {notice ? <span className="mdisc-muted" role="status">{notice}</span> : null}
        {error ? <span className="mdisc-error" role="alert">{error}</span> : null}
        <button type="button" className="mdisc-button mdisc-button-dark mdisc-push" disabled={busy} onClick={() => void save()}>Save</button>
      </div>
    </section>
  );
}
