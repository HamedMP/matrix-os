import { useState, type ReactNode } from "react";
import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserPreferences } from "@matrix-os/contracts/browser-runs";
import { BrowserSettings, type BrowserSettingsSection } from "../browser-app/BrowserSettings";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";

type BrowserSettingsTab = BrowserSettingsSection | "agent-access";

/** Figma 84.16 order; the page opens on Agent access. */
const TABS: ReadonlyArray<{ id: BrowserSettingsTab; label: string }> = [
  { id: "profiles", label: "Profiles" },
  { id: "routing", label: "Routing" },
  { id: "agent-access", label: "Agent access" },
  { id: "downloads", label: "Downloads" },
];

/**
 * Settings › Browser (Figma 84.16): the tab strip over WS-9's Profiles, Routing and Downloads (Figma 20.7) and
 * section 84's Agent access, passed in unchanged.
 */
export function BrowserSettingsTabs({ client, agentAccess }: { client: BrowserRunsClient; agentAccess: ReactNode }) {
  const [tab, setTab] = useState<BrowserSettingsTab>("agent-access");
  const label = TABS.find((item) => item.id === tab)?.label ?? "";
  return (
    <div className="mx-browser-settings-tabs flex flex-col gap-4">
      <PageTabs label="Browser settings" items={TABS} value={tab} onChange={(id) => setTab(id as BrowserSettingsTab)} />
      <div role="tabpanel" aria-label={label}>
        {tab === "agent-access" ? agentAccess : <PreferencesTab settings={client.settings} section={tab} />}
      </div>
    </div>
  );
}

function PreferencesTab({ settings, section }: { settings: BrowserRunsClient["settings"]; section: BrowserSettingsSection }) {
  if (!settings) return <p className="text-[13px]">Browser settings are unavailable on this computer</p>;
  return <Preferences settings={settings} section={section} />;
}

/** One view for the three preference tabs, so switching between them doesn't reload. */
function Preferences({ settings, section }: { settings: NonNullable<BrowserRunsClient["settings"]>; section: BrowserSettingsSection }) {
  const resource = useSectionResource((signal) => settings.get({ signal }), "browser-settings");
  // The latest saved row, shown until a reload brings an equal or newer revision.
  const [saved, setSaved] = useState<BrowserPreferences | null>(null);
  const [failed, setFailed] = useState(false);
  const data = resource.data;
  if (!data) return resource.status === "error" ? <SectionError title="Browser settings unavailable" onRetry={resource.reload} /> : <SectionLoading slow={resource.slow} label="Loading browser settings" />;
  const preferences = saved && saved.revision >= data.preferences.revision ? saved : data.preferences;
  const onChange = (change: Partial<Omit<BrowserPreferences, "revision">>) => {
    setFailed(false);
    settings.set({ baseRevision: preferences.revision, ...change }).then(setSaved, (error: unknown) => {
      // A stale revision or a failed save: show the stored values, never a choice that wasn't kept.
      console.warn("[browser-settings] save failed", error instanceof Error ? error.name : "UnknownError");
      setFailed(true);
      setSaved(null);
      resource.reload();
    });
  };
  return (
    <>
      {failed ? <p role="alert" className="bu-caption">Couldn't save. Showing the current settings.</p> : null}
      <BrowserSettings source={{ profiles: data.profiles, preferences, onChange }} section={section} />
    </>
  );
}
