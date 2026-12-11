import { mergeStudioSharedRef, studioHost, tabSurfaces, resolveTabSurface } from "@matrix-os/ui/studio";
import { StudioTabRefSchema, type StudioSharedTabRef } from "@matrix-os/contracts/studio";
import { requestFilesLocation } from "@matrix-os/ui/files-explorer";
import { FILES_WORKSPACE_TAB_SPEC, useTabs } from "../../stores/tabs";
import { useFilesNavigation } from "../../stores/files-navigation";
import { useConnection } from "../../stores/connection";
import { useUi } from "../../stores/ui";
import { isSettingsSectionId } from "../settings/SettingsView";

/** Opens or focuses a shared scope's one tab; its ref takes a newer generation and keeps an established incarnation. */
export function openDesktopSharedTab(ref: StudioSharedTabRef, title: string): string {
  const id = useTabs.getState().openTab({ kind: "studio", title, studioRef: ref });
  const existing = useTabs.getState().tabs.find((tab) => tab.id === id)?.studioRef;
  if (existing?.kind === "shared") useTabs.getState().replaceStudioRef(id, mergeStudioSharedRef(existing, ref));
  return id;
}

/** ENG-570: a shared terminal tab's bound incarnation, written into its ref. */
export function bindDesktopSharedTerminal(tabId: string, incarnation: string): void {
  const existing = useTabs.getState().tabs.find((tab) => tab.id === tabId)?.studioRef;
  if (existing?.kind !== "shared" || existing.resourceKind !== "terminal") return;
  const next = StudioTabRefSchema.safeParse({ ...existing, terminalIncarnation: incarnation });
  if (next.success) useTabs.getState().replaceStudioRef(tabId, next.data);
}

let inlineFolder: (() => boolean) | null = null;

/** Keeps the keyboard callback tied to the mounted Studio root. */
export function bindDesktopInlineFolder(run: () => boolean): () => void {
  inlineFolder = run;
  return () => { if (inlineFolder === run) inlineFolder = null; };
}

/**
 * Binds the shared StudioHost to Electron's tab workspace (program D13): `openTab` opens a "studio"
 * tab rendered from the registered surface; `openSettings` opens Settings at that section when it
 * exists there, else Settings' default page.
 */
export function bindDesktopStudioHost(options: { openRightPanel?: (tabId: string) => void } = {}): () => void {
  return studioHost.bind({
    openInlineFolder: () => inlineFolder?.() ?? false,
    ...(options.openRightPanel ? { openRightPanel: options.openRightPanel } : {}),
    openTab(ref, options) {
      const surface = resolveTabSurface(ref, tabSurfaces.list());
      const previous = useTabs.getState().activeTabId;
      // A chat ref (e.g. WS-5's "Open Matrix chat") opens that conversation in the Chat surface, not a studio tab.
      if (ref.kind === "chat") useTabs.getState().openTab({ kind: "chat", title: options?.title ?? "Chat", chatId: ref.chatId, chatView: "conversation", closable: false });
      // The builtin Browser is Electron's native Browser tab (WS-9 84.4 Take control), not a registered surface.
      else if (ref.kind === "builtin" && ref.path === "__browser__") useTabs.getState().openTab({ kind: "browser", title: options?.title ?? "Browser" });
      // ENG-767: one tab per shared scope ("shared|<scopeId>"); a newer generation updates that tab's ref in place.
      else if (ref.kind === "shared") openDesktopSharedTab(ref, options?.title ?? surface?.title ?? "Shared item");
      else useTabs.getState().openTab({ kind: "studio", title: options?.title ?? surface?.title ?? "Studio", studioRef: ref });
      // focus:false opens in the background. Electron has no split view yet: split placements open a tab.
      if (options?.focus === false && previous) useTabs.getState().focusTab(previous);
    },
    openFile(computerId, path) {
      if (computerId === `computer:${useConnection.getState().runtimeSlot ?? "primary"}`) {
        useFilesNavigation.getState().navigate(path);
      } else if (computerId.startsWith("computer:")) {
        // P1: another Matrix computer's file opens in Files on THAT computer (WS-9's location slot), never at the same
        // path on this one.
        requestFilesLocation({ computerId, path });
      } else {
        // This computer and SSH machines get Files with the local gateway launcher (requests/ws9-to-matrix-node-…).
        console.warn("[studio] openFile for this computer or an SSH machine is not available yet");
        return;
      }
      useTabs.getState().openTab(FILES_WORKSPACE_TAB_SPEC);
    },
    openSettings(pageId, options) {
      if (isSettingsSectionId(pageId)) useUi.getState().requestSettingsSection(pageId, options);
      useTabs.getState().openTab({ kind: "settings", title: "Settings" });
    },
  });
}
