import { useCallback, useEffect, useState } from "react";
import type { RabbitPreferences } from "@matrix-os/contracts";
import type { MessagingClient } from "./messaging-client.js";
import { Switch } from "./slack/MessagingSwitch.js";
import { panelBox, panelDivider, panelMuted, panelRow } from "./RabbitChannelPanel.js";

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

export function RabbitPreferencesPanel({ client }: { client: MessagingClient }) {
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

  if (!prefs) return notice ? <p role="alert" style={panelMuted}>{notice}</p> : null;
  return (
    <div style={panelBox} aria-label="Messaging preferences">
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
            <select aria-label="Quiet hours start" value={prefs.quietStart} onChange={(event) => void change({ quietStart: event.target.value })}>
              {HOURS.map((hour) => <option key={hour} value={hour}>{hour}</option>)}
            </select>
            to
            <select aria-label="Quiet hours end" value={prefs.quietEnd} onChange={(event) => void change({ quietEnd: event.target.value })}>
              {HOURS.map((hour) => <option key={hour} value={hour}>{hour}</option>)}
            </select>
          </span>
        </div>
      ) : null}
      <div style={panelDivider}>
        <div><p style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>Ask before acting on messages</p><p style={panelMuted}>Matrix asks before running anything a message asks for.</p></div>
        <Switch label="Ask before acting on messages" checked={prefs.askBeforeActing} onCheckedChange={(askBeforeActing) => void change({ askBeforeActing })} />
      </div>
      {notice ? <p role="alert" style={{ ...panelMuted, padding: "0 14px 12px" }}>{notice}</p> : null}
    </div>
  );
}
