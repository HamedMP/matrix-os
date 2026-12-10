/**
 * Studio's Settings registry and Web's classic sections name two pages differently (Electron and the registry use the
 * Studio ids). studioHost.openSettings(pageId) takes Studio ids; the Web Settings component takes section ids.
 */
const STUDIO_TO_SECTION: Readonly<Record<string, string>> = { runtime: "computers", usage: "ai-usage" };
const SECTION_TO_STUDIO: Readonly<Record<string, string>> = { computers: "runtime", "ai-usage": "usage" };

/** The Web section for a Studio page id, or null when Web has no such page. */
export function settingsSectionForPage(pageId: string, isSection: (id: string) => boolean): string | null {
  const section = STUDIO_TO_SECTION[pageId] ?? pageId;
  return isSection(section) ? section : null;
}

/** The Studio registry page that shows a Web section. */
export function studioPageForSection(section: string): string {
  return SECTION_TO_STUDIO[section] ?? section;
}
