import { focusLibraryRabbitSearch, LibraryRabbitDetails, LibraryRabbitSidebar, LibraryRabbitWelcome, LibrarySessionRowMenu,
  LibraryShell, libraryBuiltinRail, libraryPageSlots, libraryRailPage, saveDraftSpace, useLibraryAgentLaunch,
  type LibraryDraftState, type OpenLibraryRabbit } from "../../../../../../packages/ui/src/studio/library/shell";
import { readLibraryStart, type LaunchKind, type PageLaunchTarget } from "../../../../../../packages/ui/src/studio/library/pages";
import type { StudioSpacesController } from "../../../../../../packages/ui/src/studio/shell/studio-spaces";
import { LibraryChat } from "../../../../../../packages/ui/src/studio/library/sessions";
import { useChatProviderCatalog } from "../chat/chat-provider-catalog";
import { createLegacyGlobalProviderCatalog } from "../chat/canonical-composer-adapter";
import { admitDesktopChatTurn } from "../chat/canonical-chat-turn-admission";
import { createCanonicalChatClient } from "../../lib/canonical-chat-client";
import type { ApiClient } from "../../lib/api";
import { LibraryRail } from "../../../../../../packages/ui/src/studio/library/shell/Rail";
import { AppsSidebarPane, MATRIX_STORE_BUILTIN_PATH } from "@matrix-os/ui/store";
import { electronAppsPaneSource } from "../store/electron-apps-pane-source";
import { localCheckoutRoot, useLibraryTarget } from "./library-target";
import { buildStudioSidebarV1, sidebarV1TerminalSpace, STUDIO_SIDEBAR_ALL, studioSidebarV1ScopeKey, type StudioSidebarV1Scope, sidebarStudioSpaceFacts, terminalDisplayName, withSidebarOwnerSpaces, type SidebarOwnerSpaces } from "@matrix-os/ui/studio/model";
import { STUDIO_ROW_END_CONFIRM_ID, useDesktopTerminalRowEnd } from "./use-desktop-terminal-row-end";
import { EndTerminalConfirm } from "./EndTerminalDialog";
import { StudioUpdateButton } from "../updates/StudioUpdateButton";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  useTerminalNavigationKeys, assignComputerIdentities, buildCurrentComputer, buildSidebarModel, sidebarComputerFromTree, sidebarComputerSource, useAccountUiConfigSource, useUiConfig, type UiConfigSdkClient, displayComputerName, StudioHome, ComputersPopover, studioHost, type RightPanelContext, computersToTree, OfflineCard, openComputer, RegistryRowMenu, ReconnectBanner, useStudioComputers, fleetHealth, FleetStatus, RightPanelHost, setActiveContext,
  ShortcutSheet, StudioViewMenu, useNewMenuSections, RailPaneHost, ShellBannerOutlet, tabSurfaceMeta, useAccountRailPreferences, useFollowTabRail, useNextNeedingYouCommand, useRailItemOnRail, useRailPane, useStudioActiveViewMarker, useStudioRootAttributes,
  activeTabBranch, safeHomeRelativeFolder, splitStudioFocusedPane, studioShortcut, StudioPageBackContext, StudioPalette, studioPaletteActions, studioPaletteInventory, studioPalettePlaces, studioSpaceRowMenu, useStudioCommandItems, projectPathsByComputer, rightPanelContextFor, type RailSdkClient, type SidebarRow,
  masterChatTabViews,
  computerIdentityStore, ComputerIdentityEditor, useComputerIdentityState, useComputerIdentitySync, type ComputerIdentityClient,
  useSidebarCollapsed, useSpaceTerminalLink, useStudioSpaceMembershipRead, useSidebarSpaceActions, createStudioSpaceInlineMode, sidebarChatKey,
  useSidebarThenBy, terminalFolderNow, withNativeFolders, type InlineCreateModeId, type InlineCreatePlace,
  isStudioInboxRef, StudioInboxContext, StudioFolderPageContext, type StudioInboxHost,
  useStudioAttention, type AttentionNotify, type AttentionSdkClient,
  sidebarSelectedFolderKey, studioScopeOpener, StudioProjectPageContext, studioProjectPageId, studioProjectPageRef, StudioScopePageContext, type SidebarScope, type StudioScopePageHost,
  studioFolderShareOpener, studioScopeFolderTarget, scopePageToken, studioScopeToken, STUDIO_SPACE_PAGE_PATH,
  useNamedSidebarSources,
  useSidebarPrFacts,
  studioTabPanel, useStudioPaneFocus,
  herdrTabTerminalIds, SidebarInlineCreate, StudioFolderBrowserDialog,
} from "@matrix-os/ui/studio";
import { FilesSidebarSlot } from "@matrix-os/ui/files-explorer";
import { invoke } from "../../lib/operator";
import { sidebarScopeComputer } from "./desktop-studio-sidebar-v1";
import { useStudioDeviceId } from "./use-studio-device-id";
import { isNativeProjectComputer, useNativeStudioProjects, withAcceptedNativeProjects } from "./use-native-studio-projects";
import { bindNativeSpaceLaunch, useDesktopStudioSpaces } from "./use-desktop-studio-spaces";
import { desktopInlineCreateModes } from "./desktop-inline-create-modes";
import { desktopAccountComputers } from "./desktop-account-computers";
import { desktopInboxTerminalOps } from "./desktop-inbox-terminal-ops";
import { DesktopStudioSharedProvider } from "../../lib/studio-shared-host";
import { useDesktopStudioTeamSharing } from "../../lib/studio-team-sharing";
import { createDesktopFolderPageHost, readDesktopProjectRoot } from "./desktop-folder-page-host";
import { createCanonicalChatAdmissionTracker, createWs5ChatClient, MasterChatsChromeProvider, useMasterChatCommands, useMasterChatsChrome } from "@matrix-os/ui";
import { ProjectIdSchema } from "@matrix-os/contracts";
import { STUDIO_LOCAL_COMPUTER_ID, StudioProjectIdSchema, studioComputerIdForSlot, type ClientViewMode, type StudioCheckout } from "@matrix-os/contracts/studio";
import { desktopWs5Request } from "../chat/use-desktop-chat-branching";
import { useDesktopStudioV2Chat } from "../chat/use-desktop-studio-v2-chat";
import { approvalShortcutHint } from "@matrix-os/ui/agents";
import { useStudioConnectors } from "@matrix-os/ui/mcp-settings";
import { desktopStudioConnectorsSource } from "./desktop-studio-connectors";
import { FILES_WORKSPACE_TAB_SPEC, useTabs } from "../../stores/tabs";
import { useBoard } from "../../stores/board";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { useShellSessions } from "../../stores/shell-sessions";
import { restoreStudioTabs, startStudioTabSaving } from "./studio-tab-restore";
import { useStudioTerminalKeys } from "./use-studio-terminal-keys";
import { openStudioTerminalBeside, registerTerminalRowMenu, setTerminalRowMenuComputer, setTerminalRowMenuPresence } from "./terminal-row-menu";
import { useDesktopPaletteNewTerminalKey, useDesktopStudioPaletteFiles } from "../../lib/studio-palette-files";
import { useDesktopStudioChats } from "./desktop-studio-chats";
import { presenceBadge, presenceStale, terminalPresence } from "./terminal-presence";
import { useDesktopAgentsInbox, useDesktopHostedSidebar, useDesktopSidebarAgents, useDesktopSidebarHerdr, useDesktopSidebarSplits } from "./use-desktop-sidebar-sources";
import { EMPTY_TERMINAL_EVENTS_STATE, mergeTerminalAgentStatus } from "@matrix-os/ui/terminal-agents";
import { desktopTerminalFolderFor, useTerminalAgentEvents } from "../../stores/terminal-agent-events";
import { projectFocusedPane, useDesktopOpenFolderCommand, useNativeProjectIngress } from "./use-native-project-ingress";
import { createDesktopProjectPageHost } from "./desktop-project-page-host";
import { useDesktopHostedFolderBrowser } from "../../lib/desktop-hosted-folder-browser";
import { openDesktopFolderTab as openFolderTab } from "./desktop-folder-open";
import { useUi } from "../../stores/ui";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { leaves } from "@matrix-os/ui/terminal-pane-tree";
import { desktopComputersStore } from "../../stores/studio/computers";
import { useFirstRun } from "../first-run/first-run-store";
import { localStudioComputers, localStudioSidebarComputers, nativeTerminalDisplayName } from "../first-run/local-studio-model";
import { useLocalTerminals } from "../terminal-window/use-local-terminals";
import { useSshMachines } from "../terminal-window/use-ssh-machines";
import { LOCAL_TERMINAL_SESSION_PREFIX, type LocalMachine, type LocalTerminalFact } from "../../../../shared/local-terminals";
import { defaultSpaceColor } from "@matrix-os/ui/terminal-pane-layout";
import { TabErrorBoundary, TabPane } from "../mission-control/TabContent";
import { StudioSurfaceChrome } from "./StudioSurfaceChrome";
import { StudioTerminalPane } from "./StudioTerminalPane";
import { StudioSettingsSidebar } from "./StudioSettingsSidebar";
import { useHostedSettingsSection } from "../settings/use-hosted-settings-section";
import { createSessionMatrixClient, matrixClientFor } from "../../lib/matrix-client";
import { createRabbitsClient } from "@matrix-os/ui/rabbits";
import { useBrowserRunsBinding } from "../chat/use-browser-runs-binding";
import { InStudioPaneContext, StudioHostedTerminalFactsContext } from "./studio-pane-context";
import { desktopRestoredPaletteItems, desktopTabScope, desktopTabViews } from "./desktop-tab-views";
import { useChecklistObservation, useOverlayLease, useShowReopenedHiddenTab, useStudioKeys } from "./desktop-studio-hooks";
import { activateStudioTab, activateStudioTabByNumber, closeStudioTab, ensureMasterChatTabFirst, isNativeEmbedTab, isStudioPageTab, openNewStudioTerminal, openStudioChatTab, openStudioRow, resolveNewTerminalTarget, selectStudioRow, studioTerminalSessionName, useStudioTarget, sidebarKeyForTab, useStudioTabsView, visibleStudioTabs } from "./studio-actions";
import { activeStudioMainTerminal, seedStudioPaneGroup, useStudioMainTerminal } from "./studio-main-terminal";
import { desktopTrafficLights, useDesktopFlagLookup } from "./use-desktop-studio-flags";
import { useDesktopStudioMaterial } from "../window/use-native-window-appearance";
import { useScopedComputerProjects } from "../../lib/scoped-computer-projects";
import { useDesktopHostShortcuts } from "../../lib/desktop-host-shortcuts";
import { localTerminalChooserSource, useDesktopRowTerminalChooser, useDesktopTerminalChooser } from "./desktop-terminal-chooser";
import { openLocalTerminalTab } from "../terminal/open-single-terminal-tab";
import { COMPUTE_NODES_FLAG, useComputeNodeComputers } from "@matrix-os/ui/compute-onboarding";
import { registerGrowthStudioSurfaces } from "@matrix-os/ui/growth";
import { desktopGrowthClient } from "./desktop-growth-client";
import DesktopRabbitMark from "../matrix-agent/DesktopRabbitMark";
import { toast } from "sonner";
import { useStudioDeviceName, useStudioSessionsLoaded } from "../../lib/studio-terminal-host";
import { useDesktopMatrixAgentEnabled } from "../matrix-agent/use-desktop-matrix-agent-enabled";

const REFRESH_MS = 30_000;
/** WS-4's Agents surfaces (and the sidebar's agent rows) ride this flag. */
const AGENTS_FLAG = "studio_v2_agents";
/** 5.1: the master chat tab is added once per app start (a view switch remounts this root; it must not re-add it). */
let masterTabEnsured = false;
const NO_FACTS: readonly LocalTerminalFact[] = [];
const NO_MACHINES: readonly LocalMachine[] = [];
const UNBOUND_PROJECT_HOST = { catalog: null, computerFor: () => null, cloneBindingFor: () => null };
/** After a chat's Delete is confirmed by the server: no tab keeps showing it. */
const closeStudioChatTabs = (chatId: string) => { for (const tab of useTabs.getState().tabs) if (tab.chatId === chatId) closeStudioTab(tab.id); };

const openComputersPage = () => studioHost.host.openTab({ kind: "builtin", computerId: "local", path: "__computers__" }, { title: "Computers" });
/** Shows the tab an open just made active (scope and folder pages open through the bound host). */
const showActiveTab = () => { const id = useTabs.getState().activeTabId; if (id) activateStudioTab(id); };
function readProjectForeground() {
  const id = useTabs.getState().activeTabId;
  return activeStudioMainTerminal(useStudioMainTerminal.getState().selection, id) ?? id;
}
function readProjectFocusedPane() {
  const foreground = readProjectForeground();
  return projectFocusedPane(typeof foreground === "string" ? foreground : foreground?.tab.id);
}
/** D66: read at each call, so the rail follows the signed-in account and survives computer switches. */
const desktopRailClient = (): RailSdkClient | null => {
  const api = useConnection.getState().api;
  return api ? matrixClientFor(api) as unknown as RailSdkClient : null;
};

/** Sidebar slice 1b: the owner-global sidebar config (`client.studio.ui.*`) on the same account client. */
const desktopUiConfigClient = (): UiConfigSdkClient | null => {
  const api = useConnection.getState().api;
  return api ? matrixClientFor(api) as unknown as UiConfigSdkClient : null;
};

/** Attention shelves (snooze, settle, Archive): `client.studio.attention.*` on the same account client. */
const desktopAttentionClient = (): AttentionSdkClient | null => {
  const api = useConnection.getState().api;
  return api ? matrixClientFor(api) as unknown as AttentionSdkClient : null;
};
const attentionNotify: AttentionNotify = { message: (text, options) => { toast(text, options); }, error: (text) => { toast.error(text); } };
/** The Inbox's external links (Open PR) open in the default browser through main's HTTPS-only opener. */
const openDesktopExternal = (url: string) => {
  invoke("shell:open-external", { url }).catch((error: unknown) => {
    console.warn("[studio] external link failed", error instanceof Error ? error.name : "unknown");
    toast.error("Couldn't open that link.");
  });
};

/** Section 89: the same account client for computer identities (`client.computers.identity`). */
const desktopIdentityClient = (): ComputerIdentityClient | null => {
  const api = useConnection.getState().api;
  return api ? matrixClientFor(api) as unknown as ComputerIdentityClient : null;
};

/** R22: the list refreshes on mount, window focus and every 30 s while visible; refresh never flashes loading over shown data. */
function useFleetRefresh() {
  const authGeneration = useConnection((s) => s.authGeneration);
  useEffect(() => {
    desktopComputersStore.signOut();
    const refresh = () => { void desktopComputersStore.refresh(); };
    // Focus also restarts retrying for computers that gave up after 5 tries (R18).
    const onFocus = () => { desktopComputersStore.reconnect(); refresh(); };
    refresh();
    const timer = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, REFRESH_MS);
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [authGeneration]);
  return useStudioComputers(desktopComputersStore);
}

function useCurrentComputerData(signedIn: boolean) {
  const api = useConnection((s) => s.api);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  const handle = useConnection((s) => s.handle);
  const computers = useRuntimeComputers((s) => s.computers);
  const shells = useShellSessions((s) => s.sessions);
  // Live agent facts arrive in their own store; merge them as the Terminals page does, so an agent that
  // starts working or needs help shows in the sidebar at once.
  const agentTabs = useTerminalAgentEvents((s) => !signedIn || s.runtimeSlot === runtimeSlot ? s.tabs : EMPTY_TERMINAL_EVENTS_STATE.tabs);
  const sessions = useMemo(() => mergeTerminalAgentStatus(shells, agentTabs), [shells, agentTabs]);
  const projects = useBoard((s) => s.projects);
  useEffect(() => {
    if (!api) return;
    const refresh = () => {
      void useShellSessions.getState().load(api);
      void useBoard.getState().loadProjects(api);
    };
    refresh();
    const timer = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [api]);
  const rawLabel = computers.find((c) => c.runtimeSlot === runtimeSlot)?.label;
  const label = rawLabel ? displayComputerName(rawLabel) : handle ? "Main computer" : "This computer";
  const kind = computers.find((c) => c.runtimeSlot === runtimeSlot)?.kind === "owned" ? "owned" as const : "matrix" as const;
  // `name` is the terminal address (the open key); the user's name for it is `subtitle`.
  const namedSessions = useMemo(() => sessions.map((s) => ({ ...s, title: s.subtitle })), [sessions]);
  return { label, kind, runtimeSlot: runtimeSlot ?? "primary", namedSessions, shells, projects, connected: Boolean(api) };
}

/** This computer and SSH terminals run in the local engine; renaming them goes through the Terminal window for now. */
function isLocalSessionName(name: string | undefined): boolean {
  return !name || name.startsWith("local:") || name.startsWith("ssh:") || name.startsWith("herdr:");
}

/** Herdr F2 on a current-computer terminal: optimistic rename through the shared sessions store. */
function renameCurrentComputerTerminal(sessionName: string, name: string): void {
  const api = useConnection.getState().api;
  if (!api) return;
  void useShellSessions.getState().rename(api, sessionName, name).then((ok) => {
    if (!ok) console.warn("[studio] terminal rename was refused");
  });
}

const LIBRARY_PROVIDER_FALLBACK = createLegacyGlobalProviderCatalog({ hasProject: false });

function DesktopLibraryDraft({ state, api, computerId, tracker, scope, projectIdFor, onStarted, onTerminal, spaces }: {
  state: LibraryDraftState;
  api: ApiClient;
  computerId: string;
  tracker: ReturnType<typeof createCanonicalChatAdmissionTracker>;
  scope: string;
  projectIdFor: (id: string) => string | undefined;
  onStarted: (chatId: string, title: string, projectId: string | null) => void;
  onTerminal: () => void;
  spaces: { controller: StudioSpacesController; computers: SidebarOwnerSpaces["computers"] };
}) {
  const provider = useChatProviderCatalog(LIBRARY_PROVIDER_FALLBACK, { api });
  const client = useMemo(() => createCanonicalChatClient(api), [api]);
  return <LibraryChat draft={state.draft} places={state.places} activeSpace={state.activeSpace}
    onChange={state.onChange} title="New chat" onOpenTerminal={onTerminal}
    catalog={provider.hasTrustedCatalog && state.draft.placement.computerId === computerId ? provider.catalog : null}
    navigate={{ computer: state.openComputer, project: state.openProject, space: state.openSpace }}
    onSend={async submitted => {
      const current = captureRuntimeGeneration();
      const spacesAuthority = spaces.controller.captureAuthority();
      const authorized = () => isCurrentRuntimeGeneration(current) && useConnection.getState().api === api;
      if (!authorized() || submitted.placement.computerId !== computerId) throw new Error("Chat computer is unavailable");
      const preferred = submitted.placement.projectId;
      const projectId = preferred ? ProjectIdSchema.parse(projectIdFor(preferred)) : null;
      const { interactionMode, permissionMode, ...selection } = submitted.selection;
      const admitted = await admitDesktopChatTurn({ client, tracker, identity: scope, scope: submitted.id,
        input: { selection, interactionMode, permissionMode, parts: [{ type: "text", text: submitted.text },
          ...submitted.attachments.map(text => ({ type: "text" as const, text }))] },
        title: submitted.text.slice(0, 80), projectId, detail: null, selectedChatId: null,
        current: () => null, onSnapshot: () => undefined,
        isCurrent: authorized, mayDispatch: authorized, canAcknowledge: authorized,
        onAccepted: () => undefined, onConfirmed: () => undefined, onPrepared: () => undefined,
      });
      if (!admitted || !authorized()) throw new Error("Chat admission could not be verified");
      const chatId = admitted.record.chat.id;
      void saveDraftSpace(spaces.controller, spacesAuthority, spaces.computers[computerId], submitted.placement.spaceId, chatId)
        .catch((error: unknown) => {
          console.warn("[studio] unable to add Chat to Space", error instanceof Error ? error.name : "UnknownError");
          if (authorized()) toast.error("Could not add this chat to the Space.");
        });
      return { chatId };
    }}
    onStarted={(chatId, submitted) => onStarted(chatId, submitted.text.slice(0, 80), submitted.placement.projectId)} />;
}

export interface DesktopStudioRootProps {
  onViewChange: (mode: ClientViewMode) => void;
  /** A renderer overlay (palette, dialog) is open: native app views step back so they cannot cover it. */
  overlayOpen?: boolean;
}

/**
 * Studio on Electron Desktop for the current computer (spec 2781 A3). Shares Electron's tab workspace,
 * so Desktop ↔ Canvas ↔ Studio keeps every open chat, terminal and app (R26).
 */
// react-doctor-disable-next-line react-doctor/no-high-complexity-react-function -- composition root for the Electron Studio shell: keys, overlay lease, checklist and row opening already live in desktop-studio-hooks.ts / studio-actions.ts; what remains is slot wiring
export function DesktopStudioRoot({ onViewChange, overlayOpen = false }: DesktopStudioRootProps) {
  const isFlagOn = useDesktopFlagLookup();
  const layout = useStudioShell((s) => s.layout);
  const setLayout = useStudioShell((s) => s.setLayout);
  const tabs = useTabs((s) => s.tabs);
  const storedActiveId = useTabs((s) => s.activeTabId);
  const mainTerminal = useStudioMainTerminal((s) => activeStudioMainTerminal(s.selection, storedActiveId));
  const activeTabId = mainTerminal?.tab.id ?? storedActiveId;
  const mainTerminalPanel = useRef<HTMLDivElement>(null);
  const hidden = useStudioTabsView((s) => s.hidden);
  const paneFocusRequest = useStudioTabsView((s) => s.paneFocusRequest);
  const status = useConnection((s) => s.status);
  const api = useConnection((s) => s.api);
  const [libraryAdmissions] = useState(createCanonicalChatAdmissionTracker);
  const authGeneration = useConnection((s) => s.authGeneration);
  useBrowserRunsBinding(); // WS-9 agent browser use: gateway-backed client
  const signedIn = status === "signed-in";
  const data = useCurrentComputerData(signedIn);
  const sessionsLoaded = useStudioSessionsLoaded();
  const fleet = useFleetRefresh();
  // This computer and SSH machines sit next to Matrix computers (R15), from the same local engine the first run uses.
  const local = useLocalTerminals();
  const ssh = useSshMachines();
  const localFacts = local.state.status === "ready" ? local.state.facts : NO_FACTS;
  const sshMachines = ssh.state.status === "ready" ? ssh.state.machines : NO_MACHINES;
  const firstRunHydrated = useFirstRun((s) => s.hydrated);
  const facts = useFirstRun((s) => s.state.facts);
  const refreshFleet = useCallback(() => { void desktopComputersStore.refresh(); }, []);
  // The sidebar selection is shared with ⌘T, + and the palette, so New terminal targets it (item 15).
  const selection = useStudioTarget((s) => s.selection);
  const setSelection = useStudioTarget((s) => s.setSelection);
  const [sidebarScope, setSidebarScope] = useState<StudioSidebarV1Scope>(STUDIO_SIDEBAR_ALL);
  const selectSidebarScope = useCallback((scope: StudioSidebarV1Scope) => {
    setSidebarScope(scope);
    setSelection(sidebarScopeComputer(scope));
  }, [setSelection]);
  // Collapsed groups are shared with the other host and kept across reloads (Hamed 2026-12-09).
  const [collapsed] = useSidebarCollapsed();
  const [sheetOpen, setSheetOpen] = useState(false);
  // 3b.12: keys Electron binds outside the registry (Settings ⌘, from its own catalog), with the current binding.
  const hostShortcuts = useDesktopHostShortcuts();
  const [popoverOpen, setPopoverOpen] = useState(false);
  useStudioRootAttributes(true, undefined, useDesktopStudioMaterial());
  useStudioActiveViewMarker(true);
  const railPane = useRailPane(isFlagOn);
  // A dev build with no signed-in owner still customizes the rail, for this session only (section 91 on dev).
  const railCustomize = useAccountRailPreferences(useConnection((s) => s.userId), desktopRailClient, { sessionFallback: import.meta.env.DEV });
  const deviceId = useStudioDeviceId();
  const nativeProjects = useNativeStudioProjects(deviceId);
  const deviceKey = deviceId ? `device:${deviceId}` : undefined;
  const { controller: spacesController, snapshot: spacesSnapshot, authorityKey: spacesAuthorityKey } = useDesktopStudioSpaces();
  useComputerIdentitySync(useConnection((s) => s.userId), desktopIdentityClient, deviceKey);
  // WS-16 growth surfaces bind to the signed-in platform host and the selected computer; a new owner or computer
  // registers them again and remounts the banner outlet, so a previous owner's state or open dialog never carries over.
  const growthUser = useConnection((s) => s.userId);
  const growthHost = useConnection((s) => s.platformHost);
  const growthSlot = useConnection((s) => s.runtimeSlot);
  const growthScope = `${growthUser ?? ""}\u0000${growthHost}\u0000${growthSlot}`;
  useEffect(() => (growthHost ? registerGrowthStudioSurfaces(desktopGrowthClient(growthHost, growthSlot)) : undefined), [growthScope]); // eslint-disable-line react-hooks/exhaustive-deps -- the scope key names every input
  // Settings (Figma 3g.1): while its tab is active, its nav takes the sidebar and the tab shows only the page.
  const settingsActive = tabs.some((t) => t.id === activeTabId && t.kind === "settings");
  // A full-page surface (Figma 4.3 Agents): no computer sidebar and no tab strip while its tab is active.
  const pageActive = tabs.some((t) => t.id === activeTabId && isStudioPageTab(t));
  // Hamed 2026-12-13 (Figma collapsed shell): on macOS a collapsed sidebar drops the title row and keeps only the
  // close light; the toggle leads the tab strip. Pages and Settings keep the title row (they show no tab strip).
  // Compact only once the window has hidden its native lights (an older main process keeps them and the title row).
  const wantCompactChrome = desktopTrafficLights() === "native" && layout.sidebarCollapsed;
  const [nativeLightsHidden, setNativeLightsHidden] = useState(false);
  const compactChrome = wantCompactChrome && nativeLightsHidden;
  useEffect(() => {
    if (desktopTrafficLights() !== "native") return undefined;
    const warn = (error: unknown) => console.warn("[studio] traffic lights:", error instanceof Error ? error.name : "UnknownError");
    let current = true;
    invoke("window:set-traffic-lights", { mode: wantCompactChrome ? "close-only" : "all" })
      .then(() => { if (current) setNativeLightsHidden(wantCompactChrome); })
      .catch((error: unknown) => { warn(error); if (current) setNativeLightsHidden(false); });
    return () => {
      current = false;
      if (wantCompactChrome) invoke("window:set-traffic-lights", { mode: "all" }).catch(warn);
    };
  }, [wantCompactChrome]);
  // "Back to app" (3g.1, 4.3): the tab that was showing before Settings or a page, else the last other tab, else close it.
  const lastAppTab = useRef<string | null>(null);
  useEffect(() => { if (storedActiveId && !settingsActive && !pageActive) lastAppTab.current = storedActiveId; }, [storedActiveId, settingsActive, pageActive]);
  const backFromSettings = () => {
    const open = visibleStudioTabs(useTabs.getState().tabs, useStudioTabsView.getState().hidden);
    const isApp = (t: (typeof open)[number]) => t.kind !== "settings" && !isStudioPageTab(t);
    const target = open.find((t) => t.id === lastAppTab.current && isApp(t)) ?? open.filter(isApp).at(-1);
    if (target) activateStudioTab(target.id);
    else if (activeTabId) closeStudioTab(activeTabId);
  };
  const backFromPage = () => {
    railPane.select("studio");
    backFromSettings();
  };
  const [settingsSection, setSettingsSection] = useHostedSettingsSection(tabs.some((t) => t.kind === "settings"));
  useOverlayLease(sheetOpen);
  useShowReopenedHiddenTab(storedActiveId);
  useStudioPaneFocus(() => mainTerminal ? mainTerminalPanel.current : studioTabPanel(activeTabId), activeTabId, paneFocusRequest);
  useChecklistObservation({ status, connected: data.connected, tabs, sessions: data.namedSessions, hydrated: firstRunHydrated });
  useStudioKeys({ onViewChange, setLayout, openSheet: () => setSheetOpen(true), isFlagOn });

  useLayoutEffect(() => {
    const { setMounted } = useStudioTabsView.getState();
    setMounted(true);
    return () => {
      setMounted(false);
      // The scope belongs to this Studio mount. New starts at All on the next entry.
      setSelection("all");
    };
  }, [setSelection]);

  const computerId = `computer:${data.runtimeSlot}`;
  // Hamed 2026-12-13: reopen the terminal and chat tabs open at the last restart once the session lists are in,
  // keeping only terminals that still run, then keep saving them (only after that, so a startup never erases them).
  const tabOwner = `${growthUser ?? "signed-out"}:${data.runtimeSlot ?? ""}`;
  const [restoredTabsFor, setRestoredTabsFor] = useState<string | null>(null);
  const localReady = local.state.status === "ready";
  useEffect(() => {
    if (restoredTabsFor === tabOwner || !sessionsLoaded || !localReady) return;
    const hosted = new Set(useShellSessions.getState().sessions.map(({ name }) => name));
    const live = (name: string) => isLocalSessionName(name)
      ? localFacts.some((fact) => fact.id === name.slice(LOCAL_TERMINAL_SESSION_PREFIX.length) && !fact.finished)
      : hosted.has(name);
    restoreStudioTabs(tabOwner, live, activateStudioTab);
    setRestoredTabsFor(tabOwner);
  }, [restoredTabsFor, tabOwner, sessionsLoaded, localReady, localFacts]);
  useEffect(() => (restoredTabsFor === tabOwner ? startStudioTabSaving(tabOwner) : undefined), [restoredTabsFor, tabOwner]);
  useEffect(() => { useStudioTarget.getState().setCurrentComputer(computerId); }, [computerId]);
  // Figma L10.2: right-click a terminal row (Open, Rename, Copy resume command, Stop agent, Delete).
  useEffect(() => { setTerminalRowMenuComputer(computerId); registerTerminalRowMenu(); }, [computerId]);
  const currentEntry = fleet.computers[computerId];
  const connection = !data.connected ? "offline" as const : currentEntry?.connection === "reconnecting" || currentEntry?.connection === "offline" ? currentEntry.connection : "connected" as const;
  const computer = useMemo(() => buildCurrentComputer({
    id: computerId, label: data.label, kind: data.kind, connection, projects: data.projects, sessions: data.namedSessions, now: Date.now(),
  }), [computerId, data.label, data.kind, connection, data.projects, data.namedSessions]);
  const localFactsById = useMemo(() => new Map(localFacts.map((fact) => [fact.id, fact])), [localFacts]);
  const localComputers = useMemo(() => localStudioComputers(typeof navigator === "undefined" ? "" : navigator.platform, localFacts, sshMachines), [localFacts, sshMachines]);
  // Paired matrix-node machines (spec 2798, Figma 87.x) follow the Matrix computers.
  const nodeComputers = useComputeNodeComputers({ enabled: isFlagOn(COMPUTE_NODES_FLAG) });
  const computers = useMemo(() => [computer, ...localComputers, ...computersToTree(fleet, Date.now(), new Set([computerId])), ...nodeComputers], [computer, localComputers, fleet, computerId, nodeComputers]);
  // 5.1 (Figma 3060:17209, t1jb call): the master chat is reached as the first tab, never as a sidebar row.
  const masterClient = useMemo(() => (api ? createWs5ChatClient(desktopWs5Request(api)) : null), [api]);
  // Slice 2: WS-4 agents with their subagents (the sidebar's agent rows and the master chat's "Sees" count).
  const agentsOn = isFlagOn(AGENTS_FLAG);
  const agentsInbox = useDesktopAgentsInbox(agentsOn);
  const sidebarAgents = useDesktopSidebarAgents(agentsInbox);
  // WS-4 inline Approve in the Inbox (every Matrix computer is `computer:<slot>` here).
  const inboxApprovals = useMemo(() => (agentsInbox ? { inbox: agentsInbox, device: "electron" } : null), [agentsInbox]);
  // WS-5: the same rows give a master chat tab its "Matrix" title and Global | computer | project switch, and the
  // global master its "Sees" counts from this Studio's computers, projects and (when on) agents, then the signed-in
  // owner's connectors by name (WS-2 source; not read before sign-in or while master chats are off).
  const masterChatOn = useDesktopStudioV2Chat() === true;
  const connectorsSource = useMemo(() => (api && masterChatOn ? desktopStudioConnectorsSource(api) : null), [api, masterChatOn]);
  const connectors = useStudioConnectors(connectorsSource, useConnection((s) => s.userId));
  const { rows: masterRows, chrome: masterChrome } = useMasterChatsChrome({ client: masterClient, enabled: masterChatOn,
    computer: { id: computerId, label: data.label },
    projectLabel: (projectId) => data.projects.find((project) => project.id === projectId || project.slug === projectId)?.name,
    openChat: openStudioChatTab,
    sees: { computers: computers.length, projects: data.projects.length, ...(agentsOn ? { agents: sidebarAgents.length } : {}) }, connectors });
  const mastersKey = masterRows.map((row) => `${row.chatId}\u0000${row.title}`).join("\n");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the rows' content: the hook returns a new [] while off
  const masters = useMemo(() => masterRows, [mastersKey]);
  const globalMaster = masters.find((row) => row.scope === "global") ?? null;
  useEffect(() => {
    // Once per app start: if the owner closes it later, it stays closed until the next start or a palette command.
    if (!globalMaster || masterTabEnsured) return;
    masterTabEnsured = true;
    ensureMasterChatTabFirst(globalMaster);
  }, [globalMaster]);
  // Sidebar slice 1b (Figma 97.2): rows come from the owner-global sidebar config (one source per signed-in account);
  // signed out starts on the defaults and keeps changes for this session only. A rejected write keeps the current config.
  const sidebarUi = useUiConfig(useAccountUiConfigSource(useConnection((s) => s.userId), desktopUiConfigClient), "sidebar");
  const sidebarConfig = sidebarUi.config;
  const patchSidebar = sidebarUi.patch;
  const patchSidebarConfig = useCallback((patch: Record<string, unknown>) => {
    void patchSidebar(patch).then((result) => { if (!result.ok) console.warn("[studio] sidebar config not saved", result.reason); });
  }, [patchSidebar]);
  // Figma 3b.2 + L10.1: this computer's chats under Chats, with the chat row menu; master chats stay tab-only (5.1).
  const masterChatIds = useMemo(() => new Set(masters.map((row) => row.chatId)), [masters]);
  const { chats, dialog: chatDeleteDialog, records: chatRecords } = useDesktopStudioChats({ computerId, api, runtimeSlot: data.runtimeSlot, authGeneration,
    projects: data.projects, openChat: openStudioChatTab, closeChatTabs: closeStudioChatTabs, masterChatIds });
  // Herdr presence per terminal tab: agent mark + status on the tab, in its pane header, and on its sidebar row (95.14).
  const eventTabs = useTerminalAgentEvents((state) => !signedIn || state.runtimeSlot === data.runtimeSlot ? state.tabs : EMPTY_TERMINAL_EVENTS_STATE.tabs);
  const eventRuntimeSlot = useTerminalAgentEvents((state) => state.runtimeSlot);
  const terminalFolderAction = (name: string) => {
    const pane = data.namedSessions.find((session) => session.name === name);
    const runtime = data.runtimeSlot;
    if (!pane || desktopTerminalFolderFor({ tabs: eventTabs, runtimeSlot: eventRuntimeSlot }, runtime, pane) === null) return undefined;
    return () => {
      const currentPane = useShellSessions.getState().sessions.find((session) => session.name === name);
      if (!currentPane || currentPane.incarnation !== pane.incarnation || (useConnection.getState().runtimeSlot ?? "primary") !== runtime) return;
      const path = desktopTerminalFolderFor(useTerminalAgentEvents.getState(), runtime, currentPane);
      if (path !== null) openFolderTab({ computerId, path });
    };
  };
  const legacyPresenceOf = useCallback((sessionName: string | undefined) => terminalPresence(sessionName, data.namedSessions, localFacts, eventTabs), [data.namedSessions, localFacts, eventTabs]);
  // Slice 2: split Studio tabs with their panes, and the read-only Herdr group.
  const sidebarSplits = useDesktopSidebarSplits();
  const sidebarHerdr = useDesktopSidebarHerdr(data.connected ? `${authGeneration}:${computerId}` : null);
  const currentSidebar = useMemo(() => {
    const sessions = signedIn ? data.shells : data.namedSessions;
    const source = sidebarComputerSource({
      id: computerId, label: data.label, kind: data.kind, connection, projects: data.projects, sessions, now: Date.now(),
    }, signedIn ? undefined : legacyPresenceOf);
    return { ...source, terminals: source.terminals.map((terminal, index) => {
      const session = sessions[index];
      return session?.subtitle ? { ...terminal, workspaceTab: { workspaceId: session.workspaceId, tabId: session.tabId, tabName: session.subtitle } } : terminal;
    }) };
  }, [computerId, data.label, data.kind, connection, data.projects, data.shells, data.namedSessions, signedIn, legacyPresenceOf]);
  const hosted = useDesktopHostedSidebar(signedIn ? data.runtimeSlot : null, currentSidebar.terminals, sidebarHerdr.terminals);
  const presenceOf = useCallback((sessionName: string | undefined) => {
    if (!hosted || isLocalSessionName(sessionName)) return legacyPresenceOf(sessionName);
    return hosted.presenceOf(sessionName);
  }, [hosted, legacyPresenceOf]);
  // Hamed 16:2x: each computer's device name feeds its default name: this device's host name (until main answers, its
  // label), "Main computer" for the primary Matrix computer, the platform or SSH name for the rest.
  const hostName = useStudioDeviceName();
  const sidebarComputers = useMemo(() => {
    return [
      { ...currentSidebar, deviceName: data.runtimeSlot === "primary" ? "Main computer" : data.label, machineId: computerId, terminals: hosted?.terminals ?? [...currentSidebar.terminals, ...sidebarHerdr.terminals], splits: sidebarSplits, herdr: sidebarHerdr.herdr },
      ...localStudioSidebarComputers(localComputers, localFactsById, Date.now()).map((source) => ({
        ...withAcceptedNativeProjects(withNativeFolders(source, localFacts), nativeProjects.projects),
        deviceName: source.id === STUDIO_LOCAL_COMPUTER_ID && hostName ? hostName : source.label, machineId: source.id,
      })),
      ...computers.slice(1 + localComputers.length).map((tree) => ({
        ...sidebarComputerFromTree(tree), deviceName: tree.label, machineId: tree.id,
      })),
    ];
  }, [computerId, data.label, data.runtimeSlot, computers, currentSidebar, hosted, sidebarSplits, sidebarHerdr, localComputers, localFactsById, localFacts, nativeProjects.projects, hostName]);
  // Then by (Status · Folder · Nothing) persists in the sidebar ui-config; an unknown persisted value reads as Status.
  const [sidebarThenBy] = useSidebarThenBy(sidebarConfig.thenBy, patchSidebarConfig);
  // One set of sources feeds the sidebar and the Inbox (slice 1c), so they never disagree.
  const baseSidebarSources = useMemo(() => ({ computers: sidebarComputers, chats, agents: sidebarAgents, now: Date.now() }), [sidebarComputers, chats, sidebarAgents]);
  const ownerSpaces = useMemo<SidebarOwnerSpaces>(() => ({
    spaces: spacesSnapshot.spaces,
    computers: {
      ...(spacesAuthorityKey ? { [computerId]: { kind: "runtime", runtimeSlot: data.runtimeSlot } } : {}),
      ...(spacesAuthorityKey && deviceId ? {
        [STUDIO_LOCAL_COMPUTER_ID]: { kind: "native", deviceId, sshHost: null },
        ...Object.fromEntries(sshMachines.map(({ name }) => [`ssh:${name}`, { kind: "native" as const, deviceId, sshHost: name }])),
      } : {}),
    },
  }), [spacesSnapshot.spaces, spacesAuthorityKey, computerId, data.runtimeSlot, deviceId, sshMachines]);
  const spaceItems = useMemo(() => bindNativeSpaceLaunch(sidebarStudioSpaceFacts(baseSidebarSources, ownerSpaces.computers), localFactsById),
    [baseSidebarSources, ownerSpaces.computers, localFactsById]);
  const linkTerminal = useSpaceTerminalLink(spacesController, spaceItems, attentionNotify.error);
  const spaceRead = useStudioSpaceMembershipRead(spacesController, spacesSnapshot, spaceItems);
  const memberships = spaceRead.memberships;
  const spaceActions = useSidebarSpaceActions(spacesController, spacesSnapshot, spaceItems, spaceRead, attentionNotify.error);
  const unnamedSidebarSources = useMemo(() => spacesAuthorityKey
    ? withSidebarOwnerSpaces(baseSidebarSources, ownerSpaces, spaceItems, memberships) : baseSidebarSources,
    [spacesAuthorityKey, baseSidebarSources, ownerSpaces, spaceItems, memberships]);
  // fid-files-office PR facts: the connected Matrix computer's items carry their folder's PR (Review, Open PR). It is the
  // only computer with a PR loader here (This computer, SSH and other computers have none yet).
  const prSidebarSources = useSidebarPrFacts(unnamedSidebarSources, computerId);
  // Hamed 15:3x: the owner's computer names (identity store) for every sidebar row and the Inbox.
  const sidebarSources = useNamedSidebarSources(prSidebarSources);
  // Attention shelves: the owner's snooze, settle and Archive state placed into the sources (inert signed out).
  const attention = useStudioAttention(useConnection((s) => s.userId), desktopAttentionClient, sidebarSources, { defaultComputerId: computerId, notify: attentionNotify });
  const placedSources = attention.sources;
  const sidebar = useMemo(() => buildSidebarModel({ ...sidebarConfig, thenBy: sidebarThenBy }, placedSources, { collapsed }),
    [sidebarConfig, sidebarThenBy, placedSources, collapsed]);
  // ENG-767 (Figma 100.7 / 100.6): Team invitations in the Inbox, the shared tab's pending row and offline presentation.
  const teamSharing = useDesktopStudioTeamSharing(isFlagOn("studio_v2_team_sharing"));
  // Automatic settles (idle days, merged PR) reach the Settled history once per item and activity.
  const settleDerived = attention.settleDerived;
  useEffect(() => { settleDerived(sidebar.settles); }, [settleDerived, sidebar.settles]);
  const sidebarV1 = useMemo(() => buildStudioSidebarV1({ ...sidebarConfig, thenBy: sidebarThenBy }, placedSources, sidebarScope, { collapsed }),
    [sidebarConfig, sidebarThenBy, placedSources, sidebarScope, collapsed]);
  const rows = sidebarV1.rows;
  const visibleTabs = useMemo(() => visibleStudioTabs(tabs, hidden), [tabs, hidden]);
  const panelTabs = useMemo(() => mainTerminal ? [...visibleTabs, mainTerminal.tab] : visibleTabs, [visibleTabs, mainTerminal]);
  // Computer identity (Figma section 89): the owner's icon and color per computer (else the default), shared by every tab.
  const computerIds = computers.map((entry) => entry.id).join("\n");
  const { entries: identityEntries } = useComputerIdentityState();
  const identities = useMemo(() => {
    const ids = computerIds.split("\n");
    return assignComputerIdentities(ids, computerIdentityStore.stored(ids, identityEntries));
  }, [computerIds, identityEntries]);
  const computerMarks = useMemo(() => [...identities.values()], [identities]);
  // The row menu's "Choose another account" reads the same live presence as the tabs and pane headers.
  useEffect(() => { setTerminalRowMenuPresence(presenceOf); }, [presenceOf]);
  const displayNameOf = useCallback((name: string, sharedScope?: string, pendingTitle?: string) => {
    if (name.startsWith(LOCAL_TERMINAL_SESSION_PREFIX)) {
      const address = name.slice(LOCAL_TERMINAL_SESSION_PREFIX.length);
      if (!localFactsById.has(address) && pendingTitle) return pendingTitle;
      return nativeTerminalDisplayName(address, localFactsById.get(address));
    }
    const session = data.namedSessions.find((candidate) => candidate.name === name);
    if (!session && !hosted?.terminals.some(row => row.id === name) && pendingTitle) return pendingTitle;
    return (!sharedScope ? hosted?.titleOf(name) : null)
      ?? terminalDisplayName({ tabName: session?.title, cwd: session?.cwd, paneId: name });
  }, [localFactsById, data.namedSessions, hosted]);
  useDesktopTerminalRowEnd(computerId, localFactsById, presenceOf, displayNameOf);
  const tabViews = useMemo(
    // A tab showing a master chat reads "Matrix · <scope>" with the globe (5.1).
    () => masterChatTabViews(desktopTabViews(panelTabs, { name: data.label, kind: data.kind, connection, identity: identities.get(computerId) }, localComputers, (id) => identities.get(id), (tab) => {
      if (tab.sharedScopeId) return null;
      const title = tab.sessionName ? displayNameOf(tab.sessionName, tab.sharedScopeId, tab.title) : null;
      const presence = presenceOf(tab.sessionName);
      return title || presence ? { title, agent: presence?.agent ?? null, badge: presenceBadge(presence?.status) } : null;
    }), (id) => visibleTabs.find((tab) => tab.id === id)?.chatId, masters),
    [visibleTabs, panelTabs, data.label, data.kind, connection, identities, computerId, localComputers, displayNameOf, presenceOf, masters],
  );
  // Studio palette (3b.9–3b.10): the live terminal/chat inventory and registered Studio commands.
  const paletteOpen = useStudioTabsView((s) => s.paletteOpen);
  const setPaletteOpen = useStudioTabsView((s) => s.setPaletteOpen);
  const registeredPaletteActions = useStudioCommandItems(isFlagOn);
  const newTerminalKey = useDesktopPaletteNewTerminalKey();
  const activeTabEntry = mainTerminal?.tab ?? tabs.find((t) => t.id === activeTabId);
  const rabbitGeneration = useConnection((state) => state.authGeneration);
  const rabbitClient = useMemo(() => api && signedIn ? createCanonicalChatClient(api).agents : undefined, [api, rabbitGeneration, growthSlot, signedIn]);
  const [openedRabbit, setOpenedRabbit] = useState<OpenLibraryRabbit>();
  const activeRabbit = openedRabbit && openedRabbit.client === rabbitClient && openedRabbit.chatId === activeTabEntry?.chatId ? openedRabbit : undefined;
  // D68: a tab whose surface declares a home rail (Discover → Team) selects it on activation.
  const activeStudioRef = activeTabEntry?.kind === "studio" ? activeTabEntry.studioRef : undefined;
  const activeRail = activeRabbit ? "rabbits" : activeTabEntry?.kind === "apps" ? "apps" : libraryBuiltinRail(activeStudioRef?.kind === "builtin" ? activeStudioRef.path : undefined)
    ?? tabSurfaceMeta(activeStudioRef ?? null).railId;
  // A home rail that is not on the rail (Tasks) lights More until the owner picks another rail item (3e.5).
  const previousRail = useRef(activeRail);
  useLayoutEffect(() => {
    const left = previousRail.current;
    previousRail.current = activeRail;
    if (left && !activeRail && railPane.activeId === left) railPane.select("studio");
  }, [activeTabId, activeRail, railPane.activeId, railPane.select]);
  const homeRailOffRail = useFollowTabRail(activeTabId, activeRail, railPane.select, useRailItemOnRail(isFlagOn, railCustomize?.prefs), railPane.activeId);
  // The right panel follows the active tab's own computer and project (D22, Tests & CI 3h.3); project folders
  // are known for the connected computer only, so another computer's tab resolves no folder rather than A's.
  const scope = desktopTabScope(activeTabEntry, computerId);
  const paletteFiles = useDesktopStudioPaletteFiles(selection === "all" ? scope.computerId : selection, data.label);
  const paletteInventory = useMemo(() => studioPaletteInventory(placedSources, computerId, {
    canOpenTerminal: (id) => id === computerId || id === STUDIO_LOCAL_COMPUTER_ID || id.startsWith("ssh:"),
    openTerminal: (id, terminal, split) => {
      if (split && id === computerId && id === scope.computerId && openStudioTerminalBeside(terminal.id)) return;
      openStudioRow({ type: "session", key: `palette:${id}:${terminal.id}`, depth: 0, computerId: id,
        projectId: terminal.projectId ?? "", session: { ...terminal, kind: terminal.kind ?? "terminal" } }, computerId);
    },
    openChat: openStudioChatTab,
    chatProject: (id) => chatRecords.find((record) => record.chat.id === id)?.projectId,
  }), [placedSources, computerId, scope.computerId, chatRecords]);
  // ⌘K Go to: computers, spaces and projects with the sidebar's marks (Hamed 2026-12-13).
  const palettePlaces = useMemo(() => studioPalettePlaces(sidebarV1, selectSidebarScope), [sidebarV1, selectSidebarScope]);
  const restoredPaletteItems = useMemo(() => desktopRestoredPaletteItems(visibleTabs, placedSources, computerId,
    paletteInventory.searchItems, activateStudioTab), [visibleTabs, placedSources, computerId, paletteInventory.searchItems]);
  // P1: a tab on another Matrix computer B reads B's projects through B's client; folders are keyed per computer, so
  // a slug on both resolves to B's own folder and nothing falls back to this computer's.
  const scopedProjects = useScopedComputerProjects(scope.computerId);
  const projectPathOf = useMemo(() => projectPathsByComputer([
    { computerId, projects: data.projects },
    ...(scopedProjects && scope.computerId !== computerId ? [{ computerId: scope.computerId, projects: scopedProjects }] : []),
  ]), [computerId, data.projects, scope.computerId, scopedProjects]);
  const panelContext = useMemo<RightPanelContext>(
    () => rightPanelContextFor({ computerId: scope.computerId, projectId: scope.projectId, activeTab: scope.activeTab }, projectPathOf, (id, path, at) => studioHost.host.openFile?.(id, path, at)),
    [scope.computerId, scope.projectId, scope.activeTab, projectPathOf],
  );
  // The active context carries the active tab's project too (the right panel's identity), for L7.1 New folder (WS-9).
  const activeProject = panelContext.project ?? null;
  // 5.1: "Open Matrix chat" and one palette entry per scope (Global, this computer, the active tab's project on this
  // computer), plus New… › Matrix chat.
  const masterProjectRef = scope.computerId === computerId && activeProject ? activeProject.id ?? activeProject.slug : null;
  const masterProjectName = masterProjectRef ? data.projects.find((project) => project.id === masterProjectRef || project.slug === masterProjectRef)?.name ?? masterProjectRef : null;
  useMasterChatCommands(masterChrome, masterProjectRef && masterProjectName ? { id: masterProjectRef, label: masterProjectName } : null);
  // The status bar's branch (Figma section 89): the active terminal's own branch, else its project's default branch.
  const activeSessionName = activeTabEntry?.sessionName ?? null;
  const activeSession = activeSessionName ? data.namedSessions.find((session) => session.name === activeSessionName) : undefined;
  const activeBranch = activeTabBranch({ session: activeSession, project: activeProject, projects: data.projects });
  useEffect(() => { setActiveContext({ computerId: scope.computerId, projectId: scope.projectId, tabId: activeTabId, project: activeProject }); }, [scope.computerId, scope.projectId, activeTabId, activeProject]);
  const health = fleetHealth(computers.map((c) => ({ id: c.id, label: c.label, connection: c.connection, kind: c.kind })), status === "signed-in");

  const openRow = useCallback((row: SidebarRow, mode: "main" | "reuse" | "tab" = "main") => {
    if (row.type === "computer") { selectSidebarScope({ kind: "computer", id: row.computer.id }); return; }
    // Settle-on-visit: opening a done item settles it (a no-op when nothing changed since).
    attention.visitRow(row);
    // Herdr parity: opening one pane of an adopted Herdr tab brings the whole tab, focused on that pane.
    if (row.type === "session" && !row.inert) {
      const names = herdrTabTerminalIds(placedSources, row.computerId, row.session.id)
        .map((id) => studioTerminalSessionName(row.computerId, id, computerId));
      if (names.every((name): name is string => name !== null)) seedStudioPaneGroup(names);
    }
    if (mode === "main") selectStudioRow(row, computerId);
    else openStudioRow(row, computerId, mode === "reuse");
  }, [selectSidebarScope, attention, computerId, placedSources]);
  // Herdr Cmd+] / Cmd+[: next / previous terminal in sidebar order, also while a terminal has focus.
  const focusedSession = useStudioPaneTrees((state) => {
    if (activeTabEntry?.kind !== "terminal" || activeTabEntry.sharedScopeId) return undefined;
    const saved = state.trees[activeTabEntry.id];
    return saved && saved.origin === activeTabEntry.sessionName
      ? leaves(saved.tab.root).find(({ id }) => id === saved.tab.focus)?.terminal : undefined;
  });
  const selectedTerminalKey = mainTerminal?.rowKey ?? sidebarKeyForTab(activeTabEntry, computerId, focusedSession);
  useTerminalNavigationKeys(sidebarV1.terminalRows, selectedTerminalKey, openRow);
  useNextNeedingYouCommand(sidebar.rows, selectedTerminalKey, openRow, toast);
  // Slice 1c (Figma 97.9): the Inbox tab reads the sidebar's sources and opens rows like a sidebar click.
  // The filter lists every computer on the account (runtime computers, This computer, SSH), not only the sidebar's.
  const runtimeComputers = useRuntimeComputers((s) => s.computers);
  const accountComputers = useMemo(() => desktopAccountComputers(runtimeComputers, localComputers), [runtimeComputers, localComputers]);
  // One object while its inputs hold (WS-3 react-doctor): a fresh value would re-render every Inbox consumer.
  const inboxHost = useMemo<StudioInboxHost>(() => ({
    sources: placedSources, onOpen: (item) => openRow(item.row, "reuse"), attention, idleShelfDays: sidebarConfig.idleShelfDays, notify: attentionNotify, accountComputers,
    openExternal: openDesktopExternal, approvals: inboxApprovals, terminalOps: desktopInboxTerminalOps,
    // ui-review (97.6 P2): no false all-clear before the first session list answer.
    ready: sessionsLoaded,
    invitations: teamSharing.invitations,
  }), [placedSources, openRow, attention, sidebarConfig.idleShelfDays, accountComputers, inboxApprovals, sessionsLoaded, teamSharing.invitations]);
  const inboxSelected = activeTabEntry?.kind === "studio" && isStudioInboxRef(activeTabEntry.studioRef);
  // Hamed 2026-12-13: Files, Apps and Inbox light their own rail item while their tab is active (Brain stayed lit).
  const mainAreaRail = activeTabEntry?.kind === "files" ? "files" : activeRail === "apps" ? "apps" : inboxSelected ? "inbox" : null;
  // Herdr F2 rename, Cmd+F find, Cmd+P picker (the sidebar search) and Cmd+Shift+W hide pane, also from a focused terminal.
  const activeTerminalTabId = activeTabEntry?.kind === "terminal" && activeTabEntry.sessionName ? activeTabEntry.id : null;
  const terminalKeys = useStudioTerminalKeys(activeTerminalTabId, {
    picker: () => document.querySelector<HTMLInputElement>(".st-sidebar-search input")?.focus(),
    hide: closeStudioTab,
  });

  // A new chat opens on a draft (not the Chat index), as the ⌘N new-context shortcut does.
  const launch = useLibraryTarget(sidebarScope, ownerSpaces, spacesAuthorityKey, computerId, selection,
    activeTabEntry?.kind === "terminal" ? scope.computerId : undefined);
  const projectId = sidebarScope.kind === "project" ? sidebarScope.id : launch?.folder
    ? sidebarComputers.find(c => c.id === launch.computerId)?.projects.find(p => p.folder === launch.folder)?.id : undefined;
  const libraryProject = projectId && launch?.computerId === computerId
    ? data.projects.find(p => (p.slug === projectId || p.id === projectId) && !p.archivedAt) : undefined;
  const projectForChat = (id: string) => data.projects.find(project => !project.archivedAt && (project.id === id || project.slug === id));
  const openLibraryChat = useCallback((projectSlug?: string) => {
    const id = useTabs.getState().openTabInstance({ kind: "work", title: "Chat", workRoute: "chat", projectSlug, chatView: "draft" });
    activateStudioTab(id);
  }, []);
  const newChat = useCallback(() => {
    if (libraryProject) openLibraryChat(libraryProject.slug);
    else if (sidebarScope.kind === "project" || launch?.folder) {
      toast.error("Open this project on its computer to start a chat.");
      return;
    } else if (launch?.computerId !== computerId) {
      toast.error("Chat needs a connected Matrix computer. Select one to start a chat.");
      return;
    } else openLibraryChat();
  }, [libraryProject, sidebarScope.kind, launch?.folder, launch?.computerId, computerId, openLibraryChat]);
  function newTerminal() { startHere(); }
  // Slice 1d (Figma 99.2; Hamed 14:4x: projects are folders): New folder and Open folder… › From a Git URL open the
  // sidebar's inline create row at the place whose "+" was used (the tab-strip New… uses this computer's home).
  const [inlineCreate, setInlineCreate] = useState<{ place: InlineCreatePlace; initialMode: InlineCreateModeId; spaceMode?: ReturnType<typeof createStudioSpaceInlineMode>; authority?: string } | null>(null);
  const inlineModes = useMemo(() => desktopInlineCreateModes(), []);
  // Figma 99.1 folder page (fid-team): the current Matrix computer's folder metadata, WS-9's Files tab, live sessions.
  // Names are read through a ref so the host stays one object while the fleet refreshes (react-doctor; context churn).
  const computerLabels = useRef(new Map<string, string>());
  const browseFolders = useRef<(computerId: string, path: string) => void>(null);
  useEffect(() => { computerLabels.current = new Map(computers.map((entry) => [entry.id, entry.label])); }, [computers]);
  const folderHost = useMemo(() => createDesktopFolderPageHost({
    computerName: (id) => computerLabels.current.get(id) ?? "this computer",
    browseFolders: (id, path) => browseFolders.current?.(id, path),
    openNew: (placeComputerId, path) => setInlineCreate({ place: { computerId: placeComputerId, parentFolder: path }, initialMode: "folder" }),
    openFiles: () => { useTabs.getState().openTab(FILES_WORKSPACE_TAB_SPEC); const id = useTabs.getState().activeTabId; if (id) activateStudioTab(id); },
  }), []);
  const activePaletteProject = activeProject && scope.computerId === computerId && (selection === "all" || selection === computerId)
    ? data.projects.find((project) => project.id === activeProject.id || project.slug === activeProject.slug) : null;
  const paletteProjectFolder = activePaletteProject?.localPath ? safeHomeRelativeFolder(activePaletteProject.localPath) : null;
  const paletteActions = studioPaletteActions(registeredPaletteActions, {
    newTerminal: sidebarScope.kind === "all" && activePaletteProject && paletteProjectFolder
      ? { run: () => { void folderHost.openTerminal?.(computerId, paletteProjectFolder); }, context: `in ${activePaletteProject.name}` }
      : { run: newTerminal, shortcut: newTerminalKey },
    newChat: { run: newChat },
    splitRight: activeTerminalTabId && !activeTabEntry?.sharedScopeId
      ? { run: () => splitStudioFocusedPane(activeTerminalTabId), shortcut: studioShortcut("terminal.split-right") } : undefined,
    switchComputer: { run: () => setPopoverOpen(true), context: data.label },
    settings: { run: () => studioHost.host.openSettings("general"), shortcut: hostShortcuts.find(({ id }) => id === "nav.settings")?.shortcut },
  });
  // Slice 5 (Figma 97.3, 97.5): the space and computer pages read the sidebar's sources and open rows like a sidebar
  // click; a group header's ↗ opens them (shown, like the Inbox), and a project/folder header's ↗ the folder page.
  const scopeOpener = useMemo(() => studioScopeOpener(placedSources, { openFolder: openFolderTab }), [placedSources]);
  const activeTab = activeTabEntry;
  const activeChatView = activeTab?.kind === "chat" || (activeTab?.kind === "work" && (activeTab.workRoute ?? "chat") === "chat");
  const selectedChatKey = activeChatView && !activeTab?.sharedScopeId && activeTab?.chatId
    && (activeTab.chatView ?? "conversation") === "conversation" ? sidebarChatKey(activeTab.chatId) : null;
  const selectedSidebarKey = selectedTerminalKey ?? selectedChatKey ?? sidebarSelectedFolderKey(rows, activeTab?.studioRef, placedSources);
  const openNativeProject = useCallback(({ projectId, title, computerId, homeComputerId }: { projectId: string; title: string; computerId?: string; homeComputerId?: string }) => {
    const ref = studioProjectPageRef(projectId, computerId);
    if (!ref) return false;
    const id = useTabs.getState().openTab({ kind: "studio", title, studioRef: ref });
    activateStudioTab(id);
    if (useTabs.getState().activeTabId !== id) return false;
    // A folder choice focuses its own checkout without overwriting the separate computer pin.
    if (homeComputerId ?? computerId) setSidebarScope({ kind: "project", id: projectId, computerId: homeComputerId ?? computerId });
    return true;
  }, []);
  const hostedProjectActions = useMemo(() => ({ openProject: openNativeProject }), [openNativeProject]);
  const hostedFolders = useDesktopHostedFolderBrowser(signedIn, hostedProjectActions);
  const hostedProjectHost = useMemo(() => {
    if (!hostedFolders) return UNBOUND_PROJECT_HOST;
    const { catalog, computerId } = hostedFolders;
    return createDesktopProjectPageHost({
      catalog, computerFor: (id) => id === computerId ? { name: data.label } : null,
      targetFor: (id) => id === computerId && hostedFolders.current()
        ? { computerId, key: catalog.key, ownerKey: catalog.key, signal: catalog.signal, clonePort: null } : null,
      openFolder: (checkout, signal) => {
        if (checkout.computerId === computerId && !signal.aborted && hostedFolders.current()) openFolderTab({ computerId, path: checkout.path });
      },
    });
  }, [hostedFolders, data.label]);
  // Project page header (Figma 5.4): New terminal in a checkout on the connected computer, New chat as a draft.
  const projectActions = useMemo(() => ({
    canOpenTerminal: (checkout: StudioCheckout) => checkout.computerId === STUDIO_LOCAL_COMPUTER_ID
      ? checkout.path.startsWith("/") : checkout.computerId === computerId && safeHomeRelativeFolder(checkout.path) !== null,
    openTerminal: (checkout: StudioCheckout) => {
      if (checkout.computerId === STUDIO_LOCAL_COMPUTER_ID) {
        void openNewStudioTerminal(checkout.computerId, checkout.path);
        return;
      }
      const folder = safeHomeRelativeFolder(checkout.path);
      if (checkout.computerId === computerId && folder !== null) void folderHost.openTerminal?.(checkout.computerId, folder);
    },
    newChat,
  }), [computerId, folderHost, newChat]);
  const hostedProjectPage = useMemo(() => ({ ...hostedProjectHost, ...projectActions }), [hostedProjectHost, projectActions]);
  const nativeProject = useNativeProjectIngress({ deviceId, computerName: localComputers[0]?.label ?? "This computer",
    computers: placedSources.computers, machines: sshMachines, hosted: hostedFolders, scopeKey: studioSidebarV1ScopeKey(sidebarScope),
    selectedComputerId: sidebarScopeComputer(sidebarScope), focusedComputerId: launch?.computerId ?? scope.computerId,
    foreground: mainTerminal ?? storedActiveId, readForeground: readProjectForeground, readFocusedPane: readProjectFocusedPane, openProject: openNativeProject,
    onAcceptedHome: nativeProjects.onAcceptedHome });
  const nativeProjectPage = useMemo(() => ({ ...nativeProject.host, ...projectActions }), [nativeProject.host, projectActions]);
  const openFolderBrowser = () => nativeProject.open();
  useDesktopOpenFolderCommand(openFolderBrowser);
  useLayoutEffect(() => { browseFolders.current = nativeProject.browseFolders; return () => { browseFolders.current = null; }; }, [nativeProject.browseFolders]);
  const nativeProjectFor = useCallback((scope: SidebarScope) => scope.kind === "project" && isNativeProjectComputer(scope.computerId)
    ? nativeProjects.projects.find(({ projectId, homeComputerId }) => projectId === scope.id && homeComputerId === scope.computerId) : undefined, [nativeProjects.projects]);
  const openScope = useCallback((scope: SidebarScope) => {
    const project = nativeProjectFor(scope);
    if (project) openNativeProject({ projectId: project.projectId, title: project.name });
    else { scopeOpener.open(scope); showActiveTab(); }
  }, [scopeOpener, nativeProjectFor, openNativeProject]);
  // Hamed 2026-12-13: the space chip above a terminal opens that space: its page when it has one, else the
  // sidebar selection, which shows the space's tabs and agents.
  const spaceScopeFor = (sessionName: string): { kind: "space"; id: string } | null => {
    if (!isLocalSessionName(sessionName)) return null;
    const address = sessionName.slice(LOCAL_TERMINAL_SESSION_PREFIX.length);
    for (const computer of placedSources.computers) {
      const terminal = computer.terminals.find(({ id }) => id === address);
      const space = terminal ? sidebarV1TerminalSpace(computer.id, terminal) : null;
      if (space) return { kind: "space", id: space.id };
    }
    return null;
  };
  const openSpaceChip = (scope: { kind: "space"; id: string }) => {
    if (scopeOpener.canOpen(scope)) openScope(scope);
    else selectSidebarScope(scope);
  };
  // Right-click a space: Colour and Rename… (Hamed 2026-12-13).
  const spaceRowMenu = useMemo(() => studioSpaceRowMenu({ controller: spacesAuthorityKey ? spacesController : undefined,
    computers: ownerSpaces.computers, openScope, onError: (message) => toast.error(message) }), [spacesAuthorityKey, spacesController, ownerSpaces.computers, openScope]);
  // ENG-767: a project or folder group header's folder, for its row menu's Share… (both flags; never home).
  const rowFolderFor = useCallback((scope: SidebarScope) => studioScopeFolderTarget(scope, placedSources), [placedSources]);
  const shareFolder = useMemo(() => studioFolderShareOpener(isFlagOn, openFolderTab), [isFlagOn]);
  const activeSpaceToken = scopePageToken(activeTab?.studioRef, STUDIO_SPACE_PAGE_PATH, "space");
  const linkedSpaceFolder = activeSpaceToken
    ? ownerSpaces.spaces.find(({ id }) => studioScopeToken(`user:${id}`) === activeSpaceToken)?.linkedProject?.folder
    : undefined;
  // Linked folders require the current Matrix runtime. Direct Computer New also supports local and SSH.
  const canActOnLinkedSpaceFolder = !linkedSpaceFolder || (
    linkedSpaceFolder.computer.kind === "runtime" &&
    linkedSpaceFolder.computer.runtimeSlot === data.runtimeSlot &&
    safeHomeRelativeFolder(linkedSpaceFolder.path) !== null
  );
  // One object while its inputs hold (WS-3 react-doctor), like the Inbox host.
  const scopeHost = useMemo<StudioScopePageHost>(() => ({
    // ui-review P2: until the first session list answer, a missing space/computer is "loading", not "gone".
    ready: sessionsLoaded && (!spacesAuthorityKey || spacesSnapshot.status !== "loading"),
    ownerSpacesController: spacesAuthorityKey ? spacesController : undefined,
    sources: placedSources, config: { ...sidebarConfig, thenBy: sidebarThenBy }, onOpen: openRow, attention, notify: attentionNotify,
    wrapRow: (row, element) => <RegistryRowMenu row={row} isFlagOn={isFlagOn} folderFor={rowFolderFor}>{element}</RegistryRowMenu>,
    openScope,
    ...(canActOnLinkedSpaceFolder ? { openFolder: openFolderTab } : {}),
    ...(canActOnLinkedSpaceFolder && shareFolder ? { shareFolder } : {}),
    // Page rows offer the Inbox's row actions (Approve, Open logs, Restart, Reply, Open PR) from the same adapters.
    rowActions: inboxHost,
    // New terminal reaches This computer, SSH machines and the current Matrix computer (others say to open them first).
    canStartTerminal: (id) => canActOnLinkedSpaceFolder && (id === STUDIO_LOCAL_COMPUTER_ID || id.startsWith("ssh:") || id === computerId),
    newTerminal: ({ computerId: id, folder }) => {
      if (folder !== undefined && folderHost.openTerminal) void folderHost.openTerminal(id, folder);
      else void openNewStudioTerminal(id);
    },
  }), [sessionsLoaded, spacesAuthorityKey, spacesController, spacesSnapshot.status, canActOnLinkedSpaceFolder, placedSources, sidebarConfig, sidebarThenBy, openRow, attention, isFlagOn, rowFolderFor, shareFolder, openScope, computerId, folderHost, inboxHost]);
  const openInline = (placeComputerId: string, initialMode: InlineCreateModeId) => setInlineCreate({ place: { computerId: placeComputerId, parentFolder: "" }, initialMode });
  // 25.1 (fid-harness 859b2bb41e): New terminal opens the agent chooser in place on This computer and the connected
  // Matrix computer; elsewhere it stays a plain shell. ⌘T is Electron's New terminal, shown on the chooser's Shell row.
  const terminalChooser = useDesktopTerminalChooser({
    target: resolveNewTerminalTarget(launch?.computerId ?? selection, activeTabEntry, computerId),
    computerId,
    onManage: () => openSettingsSection("agents-providers"),
    shellShortcut: "Mod+T",
  });
  // Item 7: This computer's and the bound Matrix computer's row "+" opens the chooser; the rest of New… sits under it.
  const rowTerminalChooser = useDesktopRowTerminalChooser({ onManage: () => openSettingsSection("agents-providers") });
  const pageAgent = useLibraryAgentLaunch(message => toast.error(message));
  function launchLibraryPage(kind: LaunchKind, target: PageLaunchTarget) {
    const id = target.computerId ?? target.checkout?.computerId;
    const folder = target.path ?? target.checkout?.path;
    const place = target.row.scope;
    if (!id || target.newWorktree) {
      toast.error(target.newWorktree ? "Create a worktree on this computer first." : "Choose a connected computer.");
      return;
    }
    if (kind === "chat") {
      const path = folder && safeHomeRelativeFolder(folder);
      const project = place.kind === "project" ? projectForChat(place.id)
        : path ? data.projects.find(project => !project.archivedAt && project.localPath && safeHomeRelativeFolder(project.localPath) === path) : undefined;
      if (id !== computerId || (place.kind === "project" || folder !== undefined) && !project) {
        toast.error("Chat is unavailable in this folder.");
        return;
      }
      openLibraryChat(project?.slug);
      return;
    }
    if (kind === "agent") {
      if (folder && id === STUDIO_LOCAL_COMPUTER_ID && folder.startsWith("/")) {
        pageAgent.open(localTerminalChooserSource({ id, name: "This computer", kind: "local", connection: "connected" }, {
          agents: () => invoke("local-terminal:agents", {}),
          open: (machine, options) => openLocalTerminalTab(machine, { ...options, checkoutPath: folder }),
        }));
      } else if (!folder) pageAgent.open(rowTerminalChooser(id)?.source() ?? null);
      else toast.error("This computer can start a terminal in the folder.");
      return;
    }
    const created = place.kind === "space" ? linkTerminal(place.id, id) : undefined;
    if (!folder || id === STUDIO_LOCAL_COMPUTER_ID && folder.startsWith("/")) {
      void openNewStudioTerminal(id, folder || undefined, created);
      return;
    }
    const path = safeHomeRelativeFolder(folder);
    if (id === computerId && path !== null) void folderHost.openTerminal?.(id, path, created);
    else toast.error("Open the folder on its computer to start a terminal.");
  }
  const pageSlots = libraryPageSlots({
    spaces: { controller: spacesController, computers: ownerSpaces.computers, facts: spaceItems },
    lastComputerId: launch?.computerId ?? computerId,
    projectFor(row) {
      if (row.scope.kind !== "project") return null;
      if (nativeProjectFor(row.scope)) return { id: row.scope.id, host: nativeProjectPage };
      if (row.scope.computerId !== hostedFolders?.computerId) return null;
      const id = StudioProjectIdSchema.safeParse(projectForChat(row.scope.id)?.id ?? row.scope.id).data;
      return id ? { id, host: hostedProjectPage } : null;
    },
    onLaunch: launchLibraryPage,
    onProjectComplete: refreshFleet,
    onProjectSession: nativeProject.openLibrarySession,
  });
  const newSpace = spacesAuthorityKey && spacesSnapshot.status==="ready" ? () => {
    setLayout({ sidebarCollapsed:false });
    const target = launch?.computerId ?? computerId;
    const identity = ownerSpaces.computers[target];
    setInlineCreate({place:{computerId:target,parentFolder:""},initialMode:"space",authority:spacesAuthorityKey,
      spaceMode:createStudioSpaceInlineMode({controller:spacesController,
        scope: identity ? {placement:{kind:"computer",computer:identity}} : undefined,
        onCreated:space=>{
        const scope = {kind:"space",id:"user:"+space.id} as const;
        selectSidebarScope(scope);
        openScope(scope);
      }})});
  } : undefined;
  function startHere() {
    const row = [...sidebarV1.sections.flatMap(section => section.rows), ...(sidebarV1.spaces ?? [])]
      .find(row => studioSidebarV1ScopeKey(row.scope) === studioSidebarV1ScopeKey(sidebarScope));
    const preferred = row && readLibraryStart(growthUser, row, spacesSnapshot.temporary);
    if (row && preferred) { launchLibraryPage("terminal", { row, ...preferred }); return; }
    if (!launch) { toast.error("Reconnect this place’s computer to start a terminal."); return; }
    if(sidebarScope.kind==="project"){
      const target=rowFolderFor(sidebarScope);
      const start = folderHost.openTerminal;
      const openProject = async () => {
        if (launch.computerId === STUDIO_LOCAL_COMPUTER_ID) {
          const catalog = nativeProject.host.catalog;
          if (!catalog || catalog.signal.aborted) return false;
          const before = readProjectForeground();
          const project = await catalog.readProject(sidebarScope.id, catalog.signal);
          if (catalog.signal.aborted || before !== readProjectForeground()) return true;
          const root = localCheckoutRoot(project, sidebarScope.id);
          if (!root) return false;
          await openNewStudioTerminal(launch.computerId, root);
          return true;
        }
        if (!start || launch.computerId !== computerId) return false;
        const root = target?.path ?? (libraryProject ? await readDesktopProjectRoot(computerId, libraryProject) : null);
        if (!root) return false;
        await start(target?.computerId ?? computerId, root);
        return true;
      };
      void openProject().then(opened => {
        if (!opened) toast.error("Open this project's folder on its computer to start a terminal.");
      }).catch((error: unknown) => {
        console.warn("[studio] project terminal unavailable", error instanceof Error ? error.name : "UnknownError");
        toast.error("Couldn't start a terminal in this project. Try again.");
      });
      return;
    }
    const created = sidebarScope.kind === "space" ? linkTerminal(sidebarScope.id, launch.computerId) : undefined;
    if (launch.folder !== undefined) {
      if (launch.computerId === STUDIO_LOCAL_COMPUTER_ID) void openNewStudioTerminal(launch.computerId, launch.folder, created);
      else if (launch.computerId === computerId && safeHomeRelativeFolder(launch.folder) !== null && folderHost.openTerminal)
        void folderHost.openTerminal(computerId, launch.folder, created);
      else toast.error("Open the linked computer to start a terminal.");
      return;
    }
    void openNewStudioTerminal(launch.computerId, undefined, created);
  }
  const newMenu = useNewMenuSections({
    newSpace:newSpace ? {run:newSpace} : undefined,
    isFlagOn, newChat: { run: newChat, shortcut: "Mod+N" },
    newTerminal: { run: startHere, shortcut: "Mod+T",
      chooser: sidebarScope.kind === "project" || sidebarScope.kind === "space" ? undefined : terminalChooser },
    newFolder: { run: () => openInline(computerId, "folder") },
    openFolder: { choose: { run: openFolderBrowser }, fromGitUrl: { run: () => openInline(computerId, "git-url") } },
  });
  const openSettingsSection = (section: string) => { useUi.getState().requestSettingsSection(section); useTabs.getState().openTab({ kind: "settings", title: "Settings" }); const id = useTabs.getState().activeTabId; if (id) activateStudioTab(id); };
  // Live Figma 3a.9: each Set up Matrix row carries its action ("Manage" once done).
  const checklistActions = {
    "computer-connected": { label: "Manage", onClick: openComputersPage },
    "terminal-opened": { label: "Open terminal", onClick: newTerminal },
    "agent-started": { label: "Manage", onClick: () => openSettingsSection("agents-providers") },
    "project-opened": { label: "New folder", onClick: () => openInline(computerId, "folder") },
  } as const;
  // Figma 21.6: the Matrix mark opens the View picker. Installed views come from the signed-in gateway.
  const manageViews = () => { useUi.getState().requestSettingsSection("views-plugins"); useTabs.getState().openTab({ kind: "settings", title: "Settings" }); const id = useTabs.getState().activeTabId; if (id) activateStudioTab(id); };
  const loadViews = api && isFlagOn("studio_v2_api") ? () => matrixClientFor(api).views.list() : undefined;

  const main = (
    <MasterChatsChromeProvider value={masterChrome}>
      {connection === "reconnecting" ? <ReconnectBanner computer={data.label} /> : null}
      <StudioPageBackContext.Provider value={backFromPage}>
      <StudioInboxContext.Provider value={inboxHost}>
      <StudioFolderPageContext.Provider value={folderHost}>
      <StudioScopePageContext.Provider value={scopeHost}>
      <StudioProjectPageContext.Provider value={nativeProjectPage}>
      <DesktopStudioSharedProvider close={closeStudioTab} renderInvitation={teamSharing.renderInvitation} offlinePresentation={teamSharing.offlinePresentation}>
      <StudioHostedTerminalFactsContext.Provider value={{ titleOf: displayNameOf, presenceOf }}>
      <InStudioPaneContext.Provider value>
      <div className="st-tab-panels">
        <EndTerminalConfirm tabId={STUDIO_ROW_END_CONFIRM_ID} />
        {connection === "offline" && panelTabs.length > 0 ? (
          <OfflineCard computer={data.label} retry={currentEntry?.retry} stopped={currentEntry?.retryStopped} onReconnect={() => desktopComputersStore.reconnect(computerId)} />
        ) : null}
        {panelTabs.length === 0 ? (
          <StudioHome place={data.label} onNewChat={newChat} onNewTerminal={newTerminal}
            checklist={firstRunHydrated ? { facts, actions: checklistActions } : undefined} />
        ): panelTabs.filter(tab => tab.studioRef?.kind !== "builtin" || libraryBuiltinRail(tab.studioRef.path) !== "rabbits").map((tab) => (
          <div key={tab.id} className="st-tab-panel" ref={tab.id === mainTerminal?.tab.id ? mainTerminalPanel : undefined}
            role={tab.id === mainTerminal?.tab.id ? "region" : "tabpanel"} aria-label={tab.id === mainTerminal?.tab.id ? `Main terminal · ${tab.sessionName ? displayNameOf(tab.sessionName) : tab.title}` : undefined}
            aria-labelledby={tab.id === mainTerminal?.tab.id ? undefined : `st-tab-${tab.id}`} hidden={tab.id !== activeTabId}>
            <TabErrorBoundary tabTitle={tab.title} onClose={() => closeStudioTab(tab.id)}>
              {tab.kind === "work" ? (
                <StudioSurfaceChrome fallbackTitle={tab.chatTitle ?? "New chat"} context={[data.projects.find((p) => p.slug === tab.projectSlug)?.name ?? tab.projectSlug, data.label]} chatId={tab.chatId}>
                  <TabPane tab={tab} active={tab.id === activeTabId && !(overlayOpen && isNativeEmbedTab(tab))} visible={tab.id === activeTabId} />
                </StudioSurfaceChrome>
              ) : tab.kind === "terminal" && tab.sessionName ? (
                <StudioTerminalPane
                  sharedChrome={!tab.sharedScopeId}
                  tabId={tab.id}
                  presence={tab.sharedScopeId ? null : presenceOf(tab.sessionName)}
                  onOpenFolder={terminalFolderAction(tab.sessionName)}
                  describe={(terminal) => {
                    const pane = tab.sharedScopeId ? null : presenceOf(terminal);
                    const session = data.namedSessions.find((candidate) => candidate.name === terminal);
                    const view = tabViews.find((candidate) => candidate.id === tab.id);
                    const native = isLocalSessionName(terminal) ? localFactsById.get(terminal.slice(LOCAL_TERMINAL_SESSION_PREFIX.length)) : undefined;
                    const spaceName = native?.space?.name;
                    const projected = tab.sharedScopeId ? undefined : hosted?.terminals.find(({ id }) => id === terminal);
                    const cwd = projected ? projected.currentFolder ?? projected.cwd : terminalFolderNow(session);
                    return {
                      title: displayNameOf(terminal, tab.sharedScopeId, terminal === tab.sessionName ? tab.title : undefined),
                      cwd: native?.currentFolder?.cwd ?? cwd ?? undefined,
                      computer: view?.computer,
                      space: spaceName && view?.computer ? { label: spaceName, machine: view.computer.name, color: defaultSpaceColor(spaceName),
                        ...(spaceScopeFor(terminal) ? { onOpen: () => openSpaceChip(spaceScopeFor(terminal)!) } : {}) } : undefined,
                      onOpenFolder: terminalFolderAction(terminal),
                      program: pane?.program, agent: pane?.agent, status: pane?.status, activity: pane?.activity, kind: pane?.kind,
                      nativeEnd: native ? { createdAtMs: native.createdAtMs, foreground: native.foreground ?? undefined } : undefined,
                      stale: presenceStale(pane), explain: pane?.explain, children: pane?.children,
                    };
                  }}
                  title={displayNameOf(tab.sessionName, tab.sharedScopeId, tab.title)}
                  renameRequest={terminalKeys.tabId === tab.id ? terminalKeys.rename : undefined}
                  findRequest={terminalKeys.tabId === tab.id ? terminalKeys.find : 0}
                  onRename={isLocalSessionName(tab.sessionName) ? undefined : (name) => renameCurrentComputerTerminal(tab.sessionName!, name)}
                  cwd={data.namedSessions.find((session) => session.name === tab.sessionName)?.cwd}
                  computer={tabViews.find((view) => view.id === tab.id)?.computer ?? { name: data.label, kind: data.kind, connection }}
                  onClose={() => closeStudioTab(tab.id)}
                >
                  <TabPane tab={tab} active={tab.id === activeTabId && !(overlayOpen && isNativeEmbedTab(tab))} visible={tab.id === activeTabId} />
                </StudioTerminalPane>
              ) : studioProjectPageId(tab.studioRef) && tab.studioRef?.kind === "builtin" && tab.studioRef.computerId !== STUDIO_LOCAL_COMPUTER_ID ? (
                <StudioProjectPageContext.Provider value={tab.studioRef.computerId === hostedFolders?.computerId ? hostedProjectPage : UNBOUND_PROJECT_HOST}>
                  <TabPane tab={tab} active={tab.id === activeTabId} visible={tab.id === activeTabId} />
                </StudioProjectPageContext.Provider>
              ) : (
                <TabPane tab={tab} active={tab.id === activeTabId && !(overlayOpen && isNativeEmbedTab(tab))} visible={tab.id === activeTabId}
                  settingsSection={tab.kind === "settings" ? settingsSection : undefined} onSettingsSectionChange={tab.kind === "settings" ? setSettingsSection : undefined}
                  onSettingsClose={tab.kind === "settings" ? backFromSettings : undefined} />
              )}
            </TabErrorBoundary>
          </div>
        ))}
      </div>
      </InStudioPaneContext.Provider>
      </StudioHostedTerminalFactsContext.Provider>
      </DesktopStudioSharedProvider>
      </StudioProjectPageContext.Provider>
      </StudioScopePageContext.Provider>
      </StudioFolderPageContext.Provider>
      </StudioInboxContext.Provider>
      </StudioPageBackContext.Provider>
    </MasterChatsChromeProvider>
  );

  const agentEnabled = useDesktopMatrixAgentEnabled();
  const sessionKey = (id:string) => {
    if(id===activeTabId)return selectedSidebarKey??undefined;
    const tab=panelTabs.find(t=>t.id===id);
    if(!tab || tab.sharedScopeId)return;
    return tab.chatId ? sidebarChatKey(tab.chatId) : sidebarKeyForTab(tab,computerId)??undefined;
  };
  const railPage = libraryRailPage(settingsActive ? "settings" : mainAreaRail ?? activeRail ?? railPane.activeId);
  const rabbitPage = railPage === "rabbits";
  const rabbitSource = useMemo(() => rabbitPage && rabbitClient && api ? {
    id: studioComputerIdForSlot(growthSlot), label: data.label,
    client: createRabbitsClient(createSessionMatrixClient(api, { authGeneration: rabbitGeneration, runtimeSlot: growthSlot }).computer(growthSlot).rabbits),
  } : undefined, [api, rabbitClient, rabbitGeneration, rabbitPage, growthSlot, data.label]);
  const railSidebar = railPage === "settings" ? <StudioSettingsSidebar section={settingsSection} onSectionChange={setSettingsSection} onBack={backFromSettings} />
    : railPage === "files" ? <FilesSidebarSlot />
    : railPage === "rabbits" ? <LibraryRabbitSidebar key={`${rabbitGeneration}:${growthSlot}`} client={rabbitClient} computer={data.label}
      source={rabbitSource} current={activeRabbit?.agent.id}
      isCurrent={() => {
        const authority = useConnection.getState();
        return authority.status === "signed-in" && authority.authGeneration === rabbitGeneration && authority.runtimeSlot === growthSlot && authority.api === api;
      }}
      onOpen={rabbit => { setOpenedRabbit(rabbit); openStudioChatTab(rabbit.chatId, rabbit.agent.name); }} />
    : railPane.pane && railPane.pane.railId === railPage ? <RailPaneHost pane={railPane.pane} />
    : railPage === "apps" ? <AppsSidebarPane source={electronAppsPaneSource} /> : null;
  return (
    <div className="st-studio-root" data-testid="studio-root">
      <LibraryShell
        {...pageSlots}
        account={growthUser}
        model={sidebarV1}
        selection={sidebarScope}
        onSelect={selectSidebarScope}
        tabs={tabViews}
        activeId={activeTabId}
        onActivate={activateStudioTab}
        onClose={closeStudioTab}
        onNew={startHere}
        onNewChat={newChat}
        agentSource={() => {
          if (sidebarScope.kind === "project" || sidebarScope.kind === "space") return null;
          const target = resolveNewTerminalTarget(launch?.computerId ?? selection, activeTabEntry, computerId);
          const id = target.kind === "matrix" ? computerId : target.kind === "local" && !target.machine ? STUDIO_LOCAL_COMPUTER_ID : null;
          return id ? rowTerminalChooser(id)?.source() ?? null : null;
        }}
        chatDraft={api && activeTabEntry?.chatView === "draft" ? {
          id: activeTabEntry.id,
          placement: { computerId, projectId: activeTabEntry.projectSlug ?? null,
            spaceId: sidebarScope.kind === "space" ? sidebarScope.id : null },
          render: state => <DesktopLibraryDraft key={state.draft.id} state={state} api={api} computerId={computerId}
            tracker={libraryAdmissions} scope={growthScope}
            spaces={{ controller: spacesController, computers: ownerSpaces.computers }}
            projectIdFor={id => projectForChat(id)?.id}
            onStarted={(chatId, title, id) => {
              const projectSlug = id ? projectForChat(id)?.slug : undefined;
              useTabs.setState(current => ({
                tabs: current.tabs.map(tab => tab.id === activeTabEntry.id
                  ? { ...tab, chatId, chatView: "conversation", chatTitle: title, projectSlug } : tab),
              }));
            }}
            onTerminal={startHere} />,
        } : undefined}
        newMenu={newMenu}
        onOpen={row => openRow(row, "reuse")}
        openScope={openScope}
        canOpen={scope => Boolean(nativeProjectFor(scope)) || scopeOpener.canOpen(scope)}
        folder={{ controller: nativeProject.controller, host: nativeProject.browserHost }}
        spacesController={spacesController}
        spacesState={spacesSnapshot.status}
        temporarySpaces={spacesSnapshot.temporary}
        startTemporarySpaces={spacesSnapshot.canStartTemporary ? spacesController.startTemporary : undefined}
        overlay={<>{pageAgent.overlay}<StudioPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        recent={[...paletteInventory.recent, ...restoredPaletteItems].slice(0, 3)}
        searchItems={[...paletteInventory.searchItems, ...restoredPaletteItems]}
        files={paletteFiles}
        actions={paletteActions}
        places={palettePlaces}
        computerLabel={data.label}
        fallback={{
          terminalContext: data.label,
          runInTerminal: () => { void openNewStudioTerminal(); },
          askMatrix: newChat,
        }}
        /></>}
        onSearchStudio={() => setPaletteOpen(true)}
        isAppsTab={id => panelTabs.some(tab => tab.id === id && (tab.chatId && tab.chatId === activeRabbit?.chatId || tab.kind === "apps" || tab.kind === "files" || tab.kind === "settings"
          || libraryRailPage(tabSurfaceMeta(tab.studioRef ?? null).railId)
          || tab.studioRef?.kind === "builtin" && (tab.studioRef.path === MATRIX_STORE_BUILTIN_PATH || libraryBuiltinRail(tab.studioRef.path))))}
        sessionKey={sessionKey}
        tabRef={id => panelTabs.find(tab => tab.id === id)?.studioRef}
        create={{ Computers: openComputersPage, Projects: openFolderBrowser, Spaces: newSpace }}
        inventory={() => {
          const all = buildStudioSidebarV1(sidebarConfig, placedSources, STUDIO_SIDEBAR_ALL, {});
          return [...all.rows, ...all.terminalRows];
        }}
        rowMenu={spaceActions.sections}
        wrapSessionRow={(row, content, revealWorkspace) => <LibrarySessionRowMenu row={row} flags={isFlagOn} folderFor={rowFolderFor} revealWorkspace={revealWorkspace}
          sections={spaceActions.sections(row)}>{content}</LibrarySessionRowMenu>}
        scopeMenu={spaceRowMenu}
        collapsed={layout.sidebarCollapsed}
        nativeLights={desktopTrafficLights() === "native"}
        sidebarWidth={layout.sidebarWidth}
        onSidebarWidthChange={sidebarWidth => setLayout({ sidebarWidth })}
        onToggleSidebar={() => setLayout({ sidebarCollapsed: !layout.sidebarCollapsed })}
        onCloseWindow={compactChrome ? () => {
          void invoke("window:close", {}).catch((error: unknown) => {
            console.warn("[studio] close window:", error instanceof Error ? error.name : "UnknownError");
          });
        } : undefined}
        onSplit={activeTerminalTabId && !activeTabEntry?.sharedScopeId ? () => splitStudioFocusedPane(activeTerminalTabId) : undefined}
        brand={<StudioViewMenu currentView="studio" onViewChange={onViewChange} onManageViews={manageViews} loadViews={loadViews}
          agentMark={agentEnabled ? <DesktopRabbitMark part="rabbit" /> : undefined} />}
        statusActions={<StudioUpdateButton api={api} activeAgents={local.state.status === "ready"
          ? localFacts.filter(fact => fact.agent && !fact.finished && (fact.status === "working" || fact.status === "blocked")).length : null} />}
        rail={<LibraryRail activeId={settingsActive ? "settings" : mainAreaRail ?? (pageActive && activeRail ? activeRail : homeRailOffRail ?? railPane.activeId)}
          isFlagOn={isFlagOn} customize={railCustomize} onSelect={id => {
            const stillOnPage = useTabs.getState().activeTabId === activeTabId;
            const leavePage = pageActive && stillOnPage && id !== activeRail && id !== "apps" && id !== "settings" && id !== "files";
            railPane.select(id);
            if (leavePage) backFromSettings();
            if (id === "apps") useTabs.getState().openTab({ kind: "apps", title: "Apps" });
            if (id === "settings") useTabs.getState().openTab({ kind: "settings", title: "Settings" });
            if (id === "files") useTabs.getState().openTab(FILES_WORKSPACE_TAB_SPEC);
            const active = useTabs.getState().activeTabId;
            if ((id === "apps" || id === "settings") && active) activateStudioTab(active);
          }} />}
        railPage={railPage ? { id: railPage, sidebar: railSidebar,
          content: railPage === "rabbits" && !activeRabbit ? <LibraryRabbitWelcome /> : undefined,
          details: railPage === "rabbits" && activeRabbit ? <LibraryRabbitDetails selection={activeRabbit} computer={data.label}
            computerName={id => computers.find(entry => entry.id === id)?.label} /> : undefined,
          onSearch: railPage === "rabbits" ? focusLibraryRabbitSearch : undefined,
        } : undefined}
        sidebarExtra={!railPage && railPane.pane ? <RailPaneHost pane={railPane.pane} />
          : inlineCreate && (!inlineCreate.spaceMode || inlineCreate.authority === spacesAuthorityKey) ? (
            <SidebarInlineCreate place={inlineCreate.place} initialMode={inlineCreate.initialMode}
              modes={inlineCreate.spaceMode ? [inlineCreate.spaceMode] : inlineModes}
              computerLabel={computers.find(item => item.id === inlineCreate.place.computerId)?.label ?? "This computer"}
              onClose={() => setInlineCreate(null)} />
          ) : undefined}
        inline={<>
          <ShellBannerOutlet key={growthScope} isFlagOn={isFlagOn} />
          {nativeProject.controller.request ? <StudioFolderBrowserDialog controller={nativeProject.controller}
            host={nativeProject.browserHost} embedded /> : null}
        </>}
        main={main}
        rightPanel={layout.rightPanel.open ? (
          <RightPanelHost context={panelContext} tabId={layout.rightPanel.tab} width={layout.rightPanel.width} isFlagOn={isFlagOn}
            onTabChange={tab => setLayout({ rightPanel: { ...layout.rightPanel, tab } })}
            onWidthChange={width => setLayout({ rightPanel: { ...layout.rightPanel, width } })}
            onClose={() => setLayout({ rightPanel: { ...layout.rightPanel, open: false } })} />
        ) : undefined}
        footer={<FleetStatus health={health} branch={activeBranch} marks={computerMarks} popoverOpen={popoverOpen} wrapHealth={segment => (
          <ComputersPopover open={popoverOpen} onOpenChange={setPopoverOpen} trigger={segment}
            computers={computers.map(c => ({ id: c.id, label: c.label, kind: c.kind, connection: c.connection, meta: c.meta ?? "", stale: c.stale, version: fleet.computers[c.id]?.version }))}
            onRefresh={refreshFleet}
            onOpenComputer={id => openComputer(id, computers.find(c => c.id === id)?.label)}
            onReconnect={id => desktopComputersStore.reconnect(id)}
            onAddComputer={openComputersPage}
            onShowAll={() => selectSidebarScope(STUDIO_SIDEBAR_ALL)}
            onManage={openComputersPage} />
        )} />}
      />

      {/* Section 89: one Icon and color picker for the sidebar, Settings › Computers and the computer page. */}
      <ComputerIdentityEditor />
      {sheetOpen ? <ShortcutSheet open onClose={() => setSheetOpen(false)} isFlagOn={isFlagOn}
        hostShortcuts={agentsOn || masterChatOn ? [...hostShortcuts, approvalShortcutHint()] : hostShortcuts}
        onOpenSettings={() => { setSheetOpen(false); useUi.getState().requestSettingsSection("shortcuts"); useTabs.getState().openTab({ kind: "settings", title: "Settings" }); }} /> : null}
      {chatDeleteDialog}
    </div>
  );
}

export { activateStudioTabByNumber };
