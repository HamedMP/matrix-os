import { useRef, useState, type ReactNode } from "react";
import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserPreferences } from "@matrix-os/contracts/browser-runs";
import { BrowserSettings, type BrowserSettingsSection } from "../browser-app/BrowserSettings";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";

type BrowserSettingsTab = BrowserSettingsSection | "agent-access";
type PreferenceChange = Partial<Omit<BrowserPreferences, "revision">>;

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
      {/* Figma 84.16: one page title, above the tabs (Agent access drops its own header here). */}
      <h2 className="m-0 text-[20px] font-semibold tracking-[-0.01em]">Browser</h2>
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
  // Changes shown at once while their save is queued or in flight (the control never waits for the server).
  const [pending, setPending] = useState<ReadonlyArray<{ id: number; change: PreferenceChange }>>([]);
  const [failed, setFailed] = useState(false);
  // Saves go one after another, each on the revision the previous save returned, so quick changes never
  // conflict with each other. A failure drops the rest of the queue (`generation`).
  const queue = useRef<Promise<void> | null>(null);
  const revision = useRef<number | null>(null);
  const generation = useRef(0);
  const nextId = useRef(0);
  const data = resource.data;
  if (!data) return resource.status === "error" ? <SectionError title="Browser settings unavailable" onRetry={resource.reload} /> : <SectionLoading slow={resource.slow} label="Loading browser settings" />;
  const confirmed = saved && saved.revision >= data.preferences.revision ? saved : data.preferences;
  const preferences = pending.reduce<BrowserPreferences>((value, entry) => ({ ...value, ...entry.change }), confirmed);
  const onChange = (change: PreferenceChange) => {
    setFailed(false);
    const id = nextId.current++;
    const gen = generation.current;
    const base = confirmed.revision;
    setPending((current) => [...current, { id, change }]);
    const settle = () => setPending((current) => current.filter((entry) => entry.id !== id));
    queue.current = (queue.current ?? Promise.resolve()).then(async () => {
      if (gen !== generation.current) return settle();
      try {
        // The newer of the last returned revision and the one shown when the change was made: a reload that
        // brought another device's newer row must not leave the next save on a stale base.
        const result = await settings.set({ baseRevision: Math.max(revision.current ?? base, base), ...change });
        revision.current = result.revision;
        setSaved(result);
        settle();
      } catch (error: unknown) {
        // A stale revision or a failed save: show the stored values, never a choice that wasn't kept.
        console.warn("[browser-settings] save failed", error instanceof Error ? error.name : "UnknownError");
        generation.current += 1;
        revision.current = null;
        setPending([]);
        setSaved(null);
        setFailed(true);
        resource.reload();
      }
    });
  };
  return (
    <>
      {pending.length > 0 ? <p role="status" className="bu-caption">Saving…</p> : null}
      {failed ? <p role="alert" className="bu-caption">Couldn't save. Showing the current settings.</p> : null}
      <BrowserSettings source={{ profiles: data.profiles, preferences, onChange }} section={section} />
    </>
  );
}
