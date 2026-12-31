import type { ComponentType } from "react";

// swarm-stub: registerSettingsPage / SettingsPage from WS-15 (`@matrix-os/ui/settings`, spec 2792 LC-11).
// Same shape as WS-15's registry so the swap is an import change. Until it lands nothing reads
// this registry, so the Voice page is not listed (it is behind studio_v2_voice either way).

export type SettingsGroupId = "ai" | "connect" | "workspace" | "interface" | "account" | "advanced";
export interface SettingsPageProps { context: Readonly<Record<string, unknown>> }
export interface SettingsPage {
  id: string;
  group: SettingsGroupId;
  label: string;
  icon: ComponentType<{ className?: string }>;
  load: () => Promise<ComponentType<SettingsPageProps>>;
  badge?: () => string | null;
  flag?: string;
  order?: number;
  keywords?: readonly string[];
}

const MAX_STUB_PAGES = 8;
const stubPages = new Map<string, SettingsPage>();

/** Stub registration: bounded, duplicate ids refused, returns the unregister. */
export function registerSettingsPage(page: SettingsPage): () => void {
  if (stubPages.has(page.id)) throw new Error(`[settings] duplicate page id "${page.id}"`);
  if (stubPages.size >= MAX_STUB_PAGES) throw new Error("[settings] stub registry is full");
  stubPages.set(page.id, page);
  return () => { if (stubPages.get(page.id) === page) stubPages.delete(page.id); };
}

/** The Voice page every renderer registers; only the page component differs. */
export function voiceSettingsPage({ icon, load }: Pick<SettingsPage, "icon" | "load">): SettingsPage {
  return {
    id: "voice", group: "ai", order: 2, label: "Voice", icon, load,
    flag: "studio_v2_voice", keywords: ["talk", "microphone", "dictation", "speech", "persona"],
  };
}
