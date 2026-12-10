import type { NotificationPreferences } from "@matrix-os/contracts/notifications";
import { useState } from "react";
import { Select, SettingsRow, Switch, type SelectOption } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { SettingsRequestError } from "../data/api";
import { useLocalP1 } from "../data/local-p1";
import { applyNotify, notifyView, type NotifyKey } from "../data/notify-model";
import { fetchNotificationPrefs, saveNotificationPrefs } from "../data/prefs-api";
import { useRemote } from "../data/use-remote";
import { Card, Section, SkeletonRows } from "../parts";

const FIXTURE: NotificationPreferences = {
  version: 1, revision: 0,
  events: { approval: true, question: true, replyFinished: true, runFailed: true, minReplySeconds: 10 },
  phone: { mode: "when_away", awayAfterSeconds: 300, replyDelaySeconds: 60 },
  content: { showPreview: false, sound: true, timeSensitive: false },
};

const SOUNDS: SelectOption<"on" | "off">[] = [{ value: "on", label: "Soft tick" }, { value: "off", label: "None" }];
const QUIET: SelectOption<string>[] = [
  { value: "off", label: "Off" },
  { value: "21", label: "21", hint: "21:00–7:00" },
  { value: "22", label: "22", hint: "22:00–7:00" },
  { value: "23", label: "23", hint: "23:00–7:00" },
];

/**
 * 17.1 Settings · Notifications (`3084:33005`). Real data: the owner's notification preferences on the
 * Main computer (`/api/notifications/preferences`). Mentions, desktop banners and quiet hours have no
 * field there yet and stay on this device (local-p1.ts).
 */
export function NotificationsPage() {
  const fixture = fixtureActive("figma");
  const remote = useRemote("notifications", fetchNotificationPrefs, !fixture);
  const local = useLocalP1();
  const [saving, setSaving] = useState(false);
  const prefs = fixture ? FIXTURE : remote.data;
  const view = prefs ? notifyView(prefs) : null;

  const change = async (key: NotifyKey, on: boolean) => {
    if (!prefs || saving) return;
    if (fixture) { notify({ tone: "info", title: "Design fixture", body: "Nothing changed." }); return; }
    const next = applyNotify(prefs, key, on);
    remote.set(next);
    setSaving(true);
    try {
      remote.set(await saveNotificationPrefs(next));
    } catch (error: unknown) {
      remote.set(prefs);
      const conflict = error instanceof SettingsRequestError && error.status === 409;
      if (conflict) void remote.reload();
      notify({ id: "notify-prefs", tone: "error", title: "Couldn't save", body: conflict ? "Changed in another window. Showing the latest." : "Try again in a moment." });
    } finally {
      setSaving(false);
    }
  };

  const row = (key: NotifyKey, title: string, description?: string) => (
    <SettingsRow
      title={title}
      description={description}
      control={view ? <Switch label={title} checked={view[key] as boolean} onChange={(on) => void change(key, on)} /> : null}
    />
  );

  if (!prefs) {
    return (
      <div className="flex flex-col gap-7">
        <Section title="When to notify">
          <Card>{remote.status === "loading" ? <SkeletonRows count={4} height={60} /> : <Unavailable missing={remote.status === "missing"} />}</Card>
        </Section>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-7">
      <Section title="When to notify">
        <Card label="When to notify">
          {row("needsYou", "An agent needs you", "Approvals, questions and permission prompts.")}
          {row("finishes", "An agent finishes", "Done and failed runs.")}
          {row("fails", "A schedule or rabbit fails")}
          <SettingsRow title="Someone mentions you in a shared chat" control={<Switch label="Someone mentions you in a shared chat" checked={local.notifyMentions} onChange={(on) => local.set("notifyMentions", on)} />} />
        </Card>
      </Section>
      <Section title="Where">
        <Card label="Where">
          <SettingsRow title="Desktop notifications" description="System banners on this computer." control={<Switch label="Desktop notifications" checked={local.desktopBanners} onChange={(on) => local.set("desktopBanners", on)} />} />
          {row("phone", "Phone", view?.phoneCaption)}
          <SettingsRow title="Sound" control={<Select label="Sound" value={view?.sound ? "on" : "off"} options={SOUNDS} onChange={(value) => void change("sound", value === "on")} />} />
          <SettingsRow title="Quiet hours" control={<Select label="Quiet hours" value={local.quietHours} options={QUIET} onChange={(value) => local.set("quietHours", value)} />} />
        </Card>
      </Section>
    </div>
  );
}

function Unavailable({ missing }: { missing: boolean }) {
  return (
    <p className="type-small m-0 px-4 py-3.5 text-text-muted">
      {missing ? "This computer doesn't keep notification settings yet. Update it to change them." : "Couldn't read notification settings. Try again in a moment."}
    </p>
  );
}
