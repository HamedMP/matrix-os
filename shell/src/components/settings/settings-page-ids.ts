/**
 * Studio's Settings registry and Web's classic sections name two pages differently (Electron and the registry use the
 * Studio ids). studioHost.openSettings(pageId) takes Studio ids; the Web Settings component takes section ids.
 * Kept free of the Settings module so hosts (and their test mocks) can resolve ids without loading Settings.
 */
const STUDIO_TO_SECTION: Readonly<Record<string, string>> = { runtime: "computers", usage: "ai-usage" };
const SECTION_TO_STUDIO: Readonly<Record<string, string>> = { computers: "runtime", "ai-usage": "usage" };

/** Web's Settings section ids; tests/shell/settings-panel.test.tsx keeps this equal to Settings.tsx's sections. */
export const WEB_SETTINGS_SECTION_IDS = [
  "agents-providers", "integrations", "messaging", "channels", "skills", "ai-usage", "chat-import", "plugins",
  "notifications", "appearance", "shortcuts", "views-plugins", "connect-agent", "cli", "organization", "identity-personality",
  "security", "billing", "computers", "cron", "system",
] as const;
export type WebSettingsSectionId = (typeof WEB_SETTINGS_SECTION_IDS)[number];

/** A Web Settings section id (for studioHost.openSettings links, after settingsSectionForPage). */
export function isSettingsSectionId(id: string): id is WebSettingsSectionId {
  return (WEB_SETTINGS_SECTION_IDS as readonly string[]).includes(id);
}

/** The Web section for a Studio page id, or null when Web has no such page. */
export function settingsSectionForPage(pageId: string, isSection: (id: string) => boolean = isSettingsSectionId): string | null {
  const section = STUDIO_TO_SECTION[pageId] ?? pageId;
  return isSection(section) ? section : null;
}

/** The Studio registry page that shows a Web section. */
export function studioPageForSection(section: string): string {
  return SECTION_TO_STUDIO[section] ?? section;
}
