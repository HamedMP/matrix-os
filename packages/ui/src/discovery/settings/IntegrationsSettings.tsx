import { useCallback, useEffect, useState } from "react";
import { DEFAULT_VOICE_PERSONAS, type DiscoveryIntegrationsSchema } from "@matrix-os/contracts/discovery";
import type { z } from "zod/v4";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";

type Integrations = z.infer<typeof DiscoveryIntegrationsSchema>;
const NAMES = { gmail: "Gmail", slack: "Slack", drive: "Drive", hubspot: "HubSpot", erp: "ERP" } as const;
const SSO = { on: "On", off: "Off", unknown: "Not reported yet" } as const;

const messageOf = (cause: unknown) => (cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");

/** 78.32 (R38): connector status and purpose, SSO (read-only), email codes for outside respondents, voice. */
export function IntegrationsSettings({ client }: { client: DiscoveryClient }) {
  const [data, setData] = useState<Integrations | null>(null);
  const [personas, setPersonas] = useState<readonly string[]>(DEFAULT_VOICE_PERSONAS);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const [next, voices] = await Promise.all([client.integrations.get(signal), client.programmes.personas(signal)]);
      if (signal?.aborted) return;
      setData(next);
      setPersonas(voices.items);
    } catch (cause: unknown) {
      if (!signal?.aborted) setError(messageOf(cause));
    }
  }, [client]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const save = async (patch: { emailCodesForOutsiders?: boolean; voicePersona?: string | null }) => {
    if (!data) return;
    setBusy(true);
    setError(null);
    try {
      setData(await client.integrations.update(data.settingsRevision, patch));
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError && cause.code === "revision_conflict" ? "Someone else changed these settings. They are up to date now; try again." : messageOf(cause));
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (!data) return error ? <p className="mdisc-error" role="alert">{error}</p> : null;
  return (
    <section className="mdisc-card mdisc-settings" aria-label="Integrations">
      <h3>Integrations</h3>
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      <ul className="mdisc-invitations">
        {data.connectors.map((row) => (
          <li key={row.id}>
            <span className="mdisc-rabbit-text"><strong>{NAMES[row.id]}</strong><span className="mdisc-muted">{row.purpose}</span></span>
            {row.status === "connected" ? <span className="mdisc-pill mdisc-pill-success">Connected</span> : <a className="mdisc-button" href={row.connectHref}>Connect</a>}
          </li>
        ))}
      </ul>
      <div className="mdisc-row-inline">
        <strong>Single sign-on</strong>
        <span className="mdisc-muted">{SSO[data.sso.status]}{data.sso.status === "on" ? ` · Require SSO for staff: ${data.sso.requireForStaff ? "on" : "off"}` : ""} · Managed in Team settings</span>
      </div>
      <label className="mdisc-row-inline">
        <input type="checkbox" checked={data.outsideRespondents.emailCodes} disabled={busy} onChange={(e) => void save({ emailCodesForOutsiders: e.target.checked })} />
        Email codes for outside respondents
      </label>
      {data.outsideRespondents.alwaysRequired ? <p className="mdisc-muted mdisc-small">Public links still ask everyone for an email code for now, whatever this setting says.</p> : null}
      <label className="mdisc-field"><span>{data.voice.label}</span>
        <select value={data.voice.persona ?? ""} disabled={busy} onChange={(e) => void save({ voicePersona: e.target.value || null })}>
          <option value="">Default voice</option>
          {personas.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </label>
    </section>
  );
}
