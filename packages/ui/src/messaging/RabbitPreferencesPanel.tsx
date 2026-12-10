import { useCallback, useEffect, useId, useState } from "react";
import type { RabbitPreferences } from "@matrix-os/contracts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { SettingsCard, SettingsRow } from "../settings/SettingsRow.js";
import { Switch } from "../studio/primitives/Switch.js";
import type { MessagingClient } from "./messaging-client.js";
import { panelBox, panelDivider, panelMuted, panelRow } from "./RabbitChannelPanel.js";
import { MessagingSelect } from "./MessagingSelect.js";

/**
 * Spec 2795 R-U2 (Figma 41.1 rows 3140:86634, 3140:86640) and R-U1 ("Ask before acting on messages"):
 * voice replies, "Matrix can message first" with quiet hours, and asking before acting. Changes apply at
 * once and reconcile with the server revision; a conflict shows the latest values and says so.
 */
const HOURS = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`);
function browserTimezone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; }
  catch (error: unknown) { if (error instanceof RangeError) return "UTC"; throw error; }
}

const HOUR_OPTIONS = HOURS.map((hour) => ({ value: hour, label: hour }));

export function RabbitPreferencesPanel({ client }: { client: MessagingClient }) {
  const senderHeading = useId();
  const [prefs, setPrefs] = useState<RabbitPreferences | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setPrefs(await client.rabbit.preferences.get()); }
    catch (error: unknown) {
      console.warn("[messaging] preferences unavailable", error instanceof Error ? error.name : "UnknownError");
      setNotice("Preferences are unavailable right now.");
    }
  }, [client]);
  useEffect(() => { void load(); }, [load]);

  const change = async (patch: Partial<Omit<RabbitPreferences, "revision">>) => {
    if (!prefs) return;
    const next = { ...prefs, ...patch, timezone: patch.timezone ?? (prefs.revision === 0 ? browserTimezone() : prefs.timezone) };
    setPrefs(next);
    setNotice(null);
    try {
      // The update schema is strict: send the values and the base revision, never `revision` itself.
      const { revision: _current, ...values } = next;
      void _current;
      const result = await client.rabbit.preferences.update({ ...values, baseRevision: prefs.revision });
      if (result.status === "conflict") { setNotice("Changed elsewhere. Showing the latest settings."); await load(); return; }
      setPrefs(result.preferences);
    } catch (error: unknown) {
      console.warn("[messaging] preferences save failed", error instanceof Error ? error.name : "UnknownError");
      setNotice("Couldn't save. Your change is still shown; try again.");
    }
  };

  return (
    <>
      <section aria-labelledby={senderHeading}>
        <h3 id={senderHeading} className="mx-settings-card__title mb-2">Who can message Matrix</h3>
        <SettingsCard>
          <SettingsRow label="Allowed senders" control={
            <Select value="owner">
              <SelectTrigger tone="studio" aria-label="Allowed senders"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="owner">Only me</SelectItem></SelectContent>
            </Select>
          } />
          {prefs ? <SettingsRow label="Ask before acting on messages" description="Confirm message actions in Studio." control={
            <Switch label="Ask before acting on messages" checked={prefs.askBeforeActing} onCheckedChange={(askBeforeActing) => void change({ askBeforeActing })} />
          } /> : null}
          {notice ? <p role="alert" className="mx-settings-row mx-settings-row__note">{notice}</p> : null}
        </SettingsCard>
      </section>
      {prefs ? <div style={panelBox} aria-label="Messaging preferences">
        <div style={panelRow}>
          <div><p style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>Voice notes</p><p style={panelMuted}>Answer a voice note with a voice note.</p></div>
          <Switch label="Voice notes" checked={prefs.voiceReplies} onCheckedChange={(voiceReplies) => void change({ voiceReplies })} />
        </div>
        <div style={panelDivider}>
          <div><p style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>Matrix can message first</p><p style={panelMuted}>Reminders, done and needs-you messages, at most 3 an hour.</p></div>
          <Switch label="Matrix can message first" checked={prefs.messageFirst} onCheckedChange={(messageFirst) => void change({ messageFirst })} />
        </div>
        {prefs.messageFirst ? (
          <div style={panelDivider}>
            <div><p style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>Quiet hours</p><p style={panelMuted}>{`Messages wait until quiet hours end (${prefs.timezone}).`}</p></div>
            <span style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
              <MessagingSelect label="Quiet hours start" value={prefs.quietStart} options={HOUR_OPTIONS} onChange={(quietStart) => void change({ quietStart })} />
              to
              <MessagingSelect label="Quiet hours end" value={prefs.quietEnd} options={HOUR_OPTIONS} onChange={(quietEnd) => void change({ quietEnd })} />
            </span>
          </div>
        ) : null}
      </div> : null}
    </>
  );
}
