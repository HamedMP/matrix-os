import { useTabs } from "../../stores/tabs";
import { parkedEmbedKeys, releaseParkedEmbed } from "./embed-parking";

const TAB_PREFIX = "tab:";
/** Separates the owning tab id from a page inside it (a Browser tab's own tabs). */
const PART = "|";
let watching = false;

function tabOpen(tabId: string): boolean {
  return useTabs.getState().tabs.some((tab) => tab.id === tabId);
}

/**
 * EmbedHost persistence for a Desktop/Studio tab (#4137): its view survives a
 * presentation switch and closes with the tab, even when the tab closes while
 * its view is parked.
 */
export function tabEmbedPersistence(tabId: string, part?: string): { persistKey: string; isOpen: () => boolean } {
  if (!watching) {
    watching = true;
    useTabs.subscribe((current, previous) => {
      if (current.tabs === previous.tabs) return;
      for (const key of parkedEmbedKeys()) {
        if (key.startsWith(TAB_PREFIX) && !tabOpen(key.slice(TAB_PREFIX.length).split(PART)[0]!)) releaseParkedEmbed(key);
      }
    });
  }
  return { persistKey: `${TAB_PREFIX}${tabId}${part ? `${PART}${part}` : ""}`, isOpen: () => tabOpen(tabId) };
}
