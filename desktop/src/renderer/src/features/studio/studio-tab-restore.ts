import { z } from "zod/v4";
import { useTabs, type Tab } from "../../lib/studio-terminal-host";

/**
 * Hamed 2026-12-13: Studio restores the terminal and chat tabs that were open when the app restarted, re-attaching to
 * terminals that are still running. Kept on this device per owner and runtime, capped, and written only after the
 * restore attempt, so an empty startup never overwrites the saved set.
 */
const STORAGE_KEY = "matrix.studio.open-tabs.v1";
export const STUDIO_RESTORE_MAX_TABS = 30;

const SavedTabSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("terminal"), sessionName: z.string().min(1).max(200), title: z.string().max(200) }),
  z.object({ kind: z.literal("chat"), chatId: z.string().min(1).max(200), title: z.string().max(200) }),
]);
const SavedSchema = z.object({
  owner: z.string().max(400),
  tabs: z.array(SavedTabSchema).max(STUDIO_RESTORE_MAX_TABS),
  active: z.number().int().min(0).max(STUDIO_RESTORE_MAX_TABS).nullable(),
});
type SavedTab = z.infer<typeof SavedTabSchema>;

function savedTab(tab: Tab): SavedTab | null {
  if (tab.sharedScopeId) return null;
  if (tab.kind === "terminal" && tab.sessionName) return { kind: "terminal", sessionName: tab.sessionName, title: tab.title };
  const chat = tab.kind === "chat" || (tab.kind === "work" && (tab.workRoute ?? "chat") === "chat");
  if (chat && tab.chatId) return { kind: "chat", chatId: tab.chatId, title: tab.chatTitle ?? tab.title };
  return null;
}

/** The restorable tabs and the active one's position among them. */
export function snapshotStudioTabs(tabs: readonly Tab[], activeTabId: string | null) {
  const kept = tabs.flatMap((tab) => { const saved = savedTab(tab); return saved ? [{ id: tab.id, saved }] : []; }).slice(0, STUDIO_RESTORE_MAX_TABS);
  const active = kept.findIndex(({ id }) => id === activeTabId);
  return { tabs: kept.map(({ saved }) => saved), active: active < 0 ? null : active };
}

function read(owner: string): z.infer<typeof SavedSchema> | null {
  try {
    const parsed = SavedSchema.safeParse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null"));
    return parsed.success && parsed.data.owner === owner ? parsed.data : null;
  } catch (error: unknown) {
    console.warn("[studio] saved tabs unreadable:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** Reopens saved tabs whose terminal is still live (chats always), in order, and activates the saved active tab. */
export function restoreStudioTabs(owner: string, isLive: (sessionName: string) => boolean, activate: (tabId: string) => void): number {
  const saved = read(owner);
  if (!saved) return 0;
  const store = useTabs.getState();
  let activeId: string | null = null;
  let restored = 0;
  saved.tabs.forEach((tab, index) => {
    if (tab.kind === "terminal") {
      if (!isLive(tab.sessionName) || store.tabs.some((open) => open.sessionName === tab.sessionName)) return;
      const id = useTabs.getState().openTabInBackground({ kind: "terminal", title: tab.title, sessionName: tab.sessionName, closable: true });
      restored += 1;
      if (index === saved.active) activeId = id;
    } else {
      useTabs.getState().openTab({ kind: "chat", title: tab.title, chatId: tab.chatId, chatView: "conversation", closable: false });
      restored += 1;
      if (index === saved.active) activeId = useTabs.getState().activeTabId;
    }
  });
  if (activeId) activate(activeId);
  return restored;
}

/** Saves the restorable tabs for this owner whenever they change. Returns the unsubscribe. */
export function startStudioTabSaving(owner: string): () => void {
  const write = () => {
    const { tabs, activeTabId } = useTabs.getState();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ owner, ...snapshotStudioTabs(tabs, activeTabId) })); }
    catch (error: unknown) { console.warn("[studio] saving tabs failed:", error instanceof Error ? error.name : "UnknownError"); }
  };
  write();
  return useTabs.subscribe((state, previous) => {
    if (state.tabs !== previous.tabs || state.activeTabId !== previous.activeTabId) write();
  });
}
