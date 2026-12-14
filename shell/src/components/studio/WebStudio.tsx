"use client";

import { focusLibraryRabbitSearch, LibraryRabbitDetails, LibraryRabbitSidebar, LibraryRabbitWelcome, LibrarySessionRowMenu,
  LibraryShell, libraryBuiltinRail, libraryPageSlots, libraryRailPage, saveDraftSpace, useLibraryAgentLaunch,
  type LibraryDraftState, type OpenLibraryRabbit } from "../../../../packages/ui/src/studio/library/shell";
import { readLibraryStart, type LaunchKind, type PageLaunchTarget } from "../../../../packages/ui/src/studio/library/pages";
import { StudioProjectCheckoutError, StudioProjectIdSchema } from "@matrix-os/contracts/studio";
import { readWebHostedProject } from "./web-hosted-project-readback";
import { studioSidebarV1ScopeKey } from "@matrix-os/ui/studio/model";
import type { StudioSpacesController } from "../../../../packages/ui/src/studio/shell/studio-spaces";
import { useWebStudioComputerLabel } from "./use-web-studio-computer";
import { LibraryChat } from "../../../../packages/ui/src/studio/library/sessions";
import { useChatProviderState } from "../chat-app-provider-setup";
import { LibraryRail } from "../../../../packages/ui/src/studio/library/shell/Rail";

import { AppsSidebarPane, MATRIX_STORE_BUILTIN_PATH } from "@matrix-os/ui/store";
import { createWebAppsPaneSource } from "../store/web-apps-pane-source";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { MasterChatsChromeProvider, OnboardingChatSlot, useMasterChatCommands, useMasterChatsChrome } from "@matrix-os/ui";
import { webWs5ChatClient } from "@/components/chat/web-ws5-chat-client";
import { useWebMasterChatFirst } from "./web-master-chat";
import { webRailSessionFallback } from "./web-rail-fallback";
import { useWebStudioV2Chat } from "@/components/chat/use-web-studio-v2-chat";
import { approvalShortcutHint } from "@matrix-os/ui/agents";
import { useStudioConnectors } from "@matrix-os/ui/mcp-settings";
import { webStudioConnectorsSource } from "./web-studio-connectors";
import { OnboardingWidgetHost } from "@/components/onboarding-widget/OnboardingWidgetHost";
import {
  BROWSER_RESERVED_SHORTCUTS, buildSidebarModel, sidebarChatKey, sidebarComputerFromTree, sidebarComputerSource, sidebarTerminalKey, useAccountUiConfigSource, useUiConfig, type UiConfigSdkClient, StudioHome, type RightPanelContext, fleetHealth, FleetStatus, isTypingTarget, RightPanelHost, setActiveContext, ShortcutSheet,
  studioHost, StudioViewMenu, useNewMenuSections, RailPaneHost, ShellBannerOutlet, surfaceProjectFor, tabSurfaceMeta, useAccountRailPreferences, useFocusActivePane, useFollowTabRail, useNextNeedingYouCommand, useRailItemOnRail, useRailPane, useStudioActiveViewMarker, useStudioRootAttributes,
  activeTabBranch, isMacPlatform, RegistryRowMenu, sessionStatus, StudioPageBackContext, matchesShortcut, splitStudioFocusedPane, studioShortcut, useStudioChordKeys, useTerminalNavigationKeys, StudioPalette, STUDIO_KIND_ICONS, studioPaletteActions, studioPaletteInventory, studioPalettePlaces, studioSpaceRowMenu, useStudioCommandItems, projectPathsByComputer, rightPanelContextFor, type RailSdkClient, type SidebarRow,
  ComputerIdentityEditor, SidebarInlineCreate, StudioFolderBrowserDialog, useComputerIdentitySync, type ComputerIdentityClient,
  masterChatTabViews, withoutMasterChats,
  useSidebarCollapsed,
  createStudioSpaceInlineMode, createStudioSpacePageInlineActions, openStudioSpacePage,
  useSidebarThenBy, terminalFolderNow, withEventFolders, type InlineCreateMode, type InlineCreateModeId, type InlineCreatePlace,
  STUDIO_INBOX_PATH, StudioInboxContext, StudioFolderPageContext, type StudioInboxHost,
  useStudioAttention, type AttentionNotify, type AttentionSdkClient,
  openFolderPage, scopePageToken, sidebarSelectedFolderKey, STUDIO_COMPUTER_PAGE_PATH, STUDIO_SPACE_PAGE_PATH, studioScopeOpener, StudioScopePageContext, type StudioScopePageHost,
  studioFolderShareOpener, studioScopeFolderTarget, type SidebarScope,
  useNamedSidebarSources,
  useSidebarPrFacts, useSidebarSpaceActions, useSpaceTerminalLink, useStudioSpaceMembershipRead,
} from "@matrix-os/ui/studio";
import { StudioComputerIdSchema, isHomeRelativeFolderPath, type ClientViewMode, type StudioSpace } from "@matrix-os/contracts/studio";
import type { ChatState } from "@/hooks/useChatState";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useWebFirstRun, useWebPaneSnapshots, useWebStudioShell } from "@/lib/studio-host-stores";
import { WebStudioSharedProvider } from "@/lib/studio-shared-host";
import { useWebStudioTeamSharing } from "@/lib/studio-team-sharing";
import { openWebSharedWindow } from "./web-shared-window";
import { WebTabSurface } from "./WebTabSurfaces";
import { useWarmTerminalTabs } from "./use-warm-terminal-tabs";
import { closeStudioFocusedPane } from "@/components/terminal/studio-client-panes";
import { StudioWebTerminalSharing } from "@/components/terminal/TerminalSharing";
import { useWebCollaborationRuntimeId } from "@/lib/collaboration-runtime-id";
import { WebEndTerminalConfirm } from "./web-end-terminal";
import { useWebTerminalClose } from "./use-web-terminal-close";
import { WEB_APPS_PATH, WEB_APPS_TITLE, WebAppsActionsContext, type WebAppsActions } from "./WebAppsTab";
import { Settings } from "@/components/Settings";
import { isSettingsSectionId, settingsSectionForPage } from "@/components/settings/settings-page-ids";
import { useSettingsNavigation } from "@/hooks/useSettingsNavigation";
import { useMobileViewport } from "@/hooks/useMobileViewport";
import { useStudioLifecycleEnabled } from "@/lib/billing";
import { getGatewayUrl } from "@/lib/gateway";
import { useWebTerminalBinding, useWebTerminalBindingRequired } from "@/lib/web-terminal-binding";
import { createWebSpaceProjectRepoResolver, useWebStudioSpaces } from "./use-web-studio-spaces";
import { useWebTerminalEvents } from "./use-web-terminal-events";
import { createGatewayGrowthClient, registerGrowthStudioSurfaces } from "@matrix-os/ui/growth";
import { useWebStudioStartup, type WebStudioStartupProps } from "./use-web-studio-startup";
import { useWebStudioIntegration } from "./use-web-studio-integration";
import { openWebStudioApp } from "./use-web-studio-apps";
import { useWebChecklistObservation } from "./use-web-checklist-observation";
import { WebProjectAgentContextNavigation } from "@/components/chat/WebProjectAgentContext";
import { COMPUTE_NODES_FLAG, useComputeNodeComputers } from "@matrix-os/ui/compute-onboarding";
import { useShellFlagLookup } from "./use-shell-studio-flags";
import { useStudioBrowserRuns } from "@matrix-os/ui/browser-runs";
import { getShellMatrixClient, SHELL_DOCUMENT_SLOT } from "@/lib/matrix-client";
import { createRabbitsClient } from "@matrix-os/ui/rabbits";
import { createWebSpaceFolderAction, webInlineCreateModes } from "./web-inline-create-modes";
import { consumeWebCreatedFolder } from "./web-folder-create-navigation";
import { openWebStudioAgentRow } from "./web-studio-agent-row";
import { useWebAccountComputerInventory, webAccountComputers } from "./use-web-account-computers";
import { webInboxTerminalOps } from "./web-inbox-terminal-ops";
import { createWebFolderPageHost } from "./web-folder-page-host";
import { useWebStudioFolderBrowser } from "./use-web-studio-folder-browser";
import { rememberWebBuiltinRef, useWebWindowRef, webBuiltinWindowPath, webChats, webHostedProjectWindowPath, webOwnerSpaceWindowRef, webTabViews, webWindowRef } from "./web-studio-model";
import { webStudioComputer } from "./web-studio-terminals";
import { openWebTerminalInFolder, openNewWebTerminal, openWebTerminalBeside, openWebTerminalInProject, openWebTerminalRef, renameWebTerminal, useWebStudioTerminals } from "./use-web-studio-terminals";
import { webPanelComputer } from "./web-right-panel";
import { useWebSidebarV1 } from "./use-web-sidebar-v1";
import { WebBrainComputerContext, webBrainComputerSelection } from "../brain/web-brain-computer-context";
import { useWebAgentsInbox, useWebSidebarAgents, useWebSidebarHerdr, useWebSidebarSplits, webDocumentSlot } from "./use-web-sidebar-sources";
import { useWebRuntimeComputerId } from "@/hooks/useWebRuntimeComputerId";
import { webPanelScope } from "./web-panel-scope";
import { WebFileAuthorityRef } from "./WebFileAuthorityRef";
import { usePreviewWindow } from "@/hooks/usePreviewWindow";
import { webStudioTerminalKey } from "./web-studio-terminal-keys";
import { setWebTerminalRowMenuState, WEB_TERMINAL_RENAME_EVENT } from "./web-terminal-row-menu";
import { useWebStudioChatRowMenu } from "./web-chat-row-menu";
import { mergeTerminalAgentStatus } from "@matrix-os/ui/terminal-agents";
import { libraryLaunch, buildStudioSidebarV1, gatewayTerminalPresence, hostedSidebarProjection, sidebarStudioSpaceFacts, STUDIO_SIDEBAR_ALL, studioScopeToken, withSidebarOwnerSpaces, type SidebarOwnerSpaces } from "@matrix-os/ui/studio/model";
import { FilesSidebarSlot } from "@matrix-os/ui/files-explorer";
import { webTerminalPaneName, webTerminalTitleOf } from "./web-studio-terminals";
import { toast } from "sonner";
import { useWebRowTerminalChooser, useWebTerminalChooser } from "./use-web-terminal-chooser";
import { StudioPaneChromeContext, type StudioPaneChrome } from "@/components/terminal/studio-pane-chrome";
import { parseTerminalRefKey } from "@/components/terminal/terminal-session-id";
import { ShellMatrixAgentHost } from "@/components/matrix-agent/ShellMatrixAgentHost";
import { ShellRabbitMark } from "@/components/matrix-agent/ShellRabbitMark";
import { useShellMatrixAgentEnabled } from "@/components/matrix-agent/use-shell-matrix-agent-enabled";

const loadInstalledViews = () => getShellMatrixClient().views.list();
const webRailClient = () => getShellMatrixClient() as unknown as RailSdkClient;
/** Sidebar slice 1b: the owner-global sidebar config (`client.studio.ui.*`) on the same account client. */
const webUiConfigClient = () => getShellMatrixClient() as unknown as UiConfigSdkClient;
/** Section 89: the account client for computer identities. Web has no This Mac, so no device key. */
const webIdentityClient = () => getShellMatrixClient() as unknown as ComputerIdentityClient;
/** Attention shelves (snooze, settle, Archive): `client.studio.attention.*` on the same account client. */
const webAttentionClient = () => getShellMatrixClient() as unknown as AttentionSdkClient;
const attentionNotify: AttentionNotify = { message: (text, options) => { toast(text, options); }, error: (text) => { toast.error(text); } };
/** The Inbox's external links (Open PR) leave in a new tab with no opener. */
const openWebExternal = (url: string) => { window.open(url, "_blank", "noopener,noreferrer"); };

const COMPUTER_ID = "computer:primary";
/** WS-4's Agents surfaces (and the sidebar's agent rows) ride this flag. */
const AGENTS_FLAG = "studio_v2_agents";

function WebLibraryDraft({ state, chat, computerId, projectIdFor, onTerminal, onStarted, spaces }: {
  state: LibraryDraftState;
  chat: ChatState;
  computerId: string;
  projectIdFor: (id: string) => string | undefined;
  onTerminal: () => void;
  onStarted: (chatId: string) => void;
  spaces: { controller: StudioSpacesController; computers: SidebarOwnerSpaces["computers"] };
}) {
  const draft = state.draft;
  const projectId = draft.placement.projectId ? projectIdFor(draft.placement.projectId) : null;
  const provider = useChatProviderState(undefined, undefined, { scopeKey: chat.authorityKey, projectId });
  const selectedProject = chat.chatProjectId ?? null;
  return <LibraryChat draft={draft} places={state.places} activeSpace={state.activeSpace}
    onChange={next => {
      state.onChange(next);
      if (next.placement.projectId === draft.placement.projectId || !chat.setChatProject) return;
      const projectId = next.placement.projectId ? projectIdFor(next.placement.projectId) : null;
      if (projectId !== undefined) void chat.setChatProject(projectId);
    }}
    navigate={{ computer: state.openComputer, project: state.openProject, space: state.openSpace }}
    onOpenTerminal={onTerminal}
    catalog={provider.hasTrustedCatalog && draft.placement.computerId === computerId && projectId === selectedProject ? provider.catalog : null}
    onSend={async submitted => {
      const spacesAuthority = spaces.controller.captureAuthority();
      if (!chat.isCurrentAuthority?.() || submitted.placement.computerId !== computerId || projectId !== selectedProject) {
        throw new Error("Chat computer is unavailable");
      }
      let accepted: string | undefined;
      const selection = submitted.selection;
      const ok = await chat.submitMessage(submitted.text, undefined, {
        instanceId: selection.instanceId, model: selection.model, interactionMode: selection.interactionMode,
        permissionMode: selection.permissionMode, modelOptions: selection.options,
        ...(submitted.attachments.length ? { promptText: [submitted.text, ...submitted.attachments].join("\n\n") } : {}),
        onAccepted: id => { accepted = id; },
      });
      if (!ok || !accepted) throw new Error("Chat admission could not be verified");
      void saveDraftSpace(spaces.controller, spacesAuthority, spaces.computers[computerId], submitted.placement.spaceId, accepted)
        .catch((error: unknown) => {
          console.warn("[studio] unable to add Chat to Space", error instanceof Error ? error.name : "UnknownError");
          if (chat.isCurrentAuthority?.()) toast.error("Could not add this chat to the Space.");
        });
      return { chatId: accepted };
    }}
    onStarted={onStarted} />;
}

export interface WebStudioProps extends WebStudioStartupProps {
  chat?: ChatState;
  /** The Desktop palette. Unused while Studio shows: Studio has its own palette (3b.9) and claims ⌘K. */
  onOpenCommandPalette?: () => void;
  onViewChange: (mode: ClientViewMode) => void;
}

/** Studio on Web Desktop for the current computer (spec 2781 A4). Shares the Web window manager with Desktop and Canvas. */
export function WebStudio({ chat, onOpenCommandPalette, onViewChange, ...startup }: WebStudioProps) {
  const shellFlagLookup = useShellFlagLookup();
  useStudioBrowserRuns(); // WS-9 agent browser use: Studio's Watch / Settings / run-window routes while mounted
  const { settingsOpen, settingsDefaultSection, settingsSectionExplicit, settingsNavigationRequestId,
    settingsOptions, consumeSettingsOptions, setSettingsOpen, openSettings } = useSettingsNavigation();
  const windows = useWindowManager((s) => s.windows);
  const focusedWindowId = useWindowManager((s) => s.focusedWindowId);
  const layout = useWebStudioShell((s) => s.layout);
  const setLayout = useWebStudioShell((s) => s.setLayout);
  // Collapsed groups are shared with the other host and kept across reloads (Hamed 2026-12-09).
  const [collapsed] = useSidebarCollapsed();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [openedTerminal, setOpenedTerminal] = useState<string | null>(null);
  const [libraryDraftId, setLibraryDraftId] = useState<string>();
  // Figma 3g.1: with the Studio v2 Settings frame, Settings takes over the sidebar and main pane (no window).
  const settingsFrameOn = useStudioLifecycleEnabled();
  const mobileViewport = useMobileViewport();
  const settingsTakeover = settingsOpen && settingsFrameOn && !mobileViewport;
  const [settingsSidebarSlot, setSettingsSidebarSlot] = useState<HTMLElement | null>(null);
  const [settingsMainSlot, setSettingsMainSlot] = useState<HTMLElement | null>(null);
  const studioSlots = useMemo(() => ({ sidebar: settingsSidebarSlot, main: settingsMainSlot }), [settingsSidebarSlot, settingsMainSlot]);
  useStudioRootAttributes(true);
  useStudioActiveViewMarker(true);
  const railPane = useRailPane(shellFlagLookup);
  // Customize the rail (D66): the signed-in account's rail, kept across computers.
  // A dev build with no signed-in owner still customizes the rail, for this session only (section 91 on dev).
  // Dev builds and the local-auth-bypass doors (QA, stable evidence) have no Clerk owner: a session-only rail there.
  // Each NEXT_PUBLIC_ variable is read literally so Next inlines it into the client bundle.
  useComputerIdentitySync(startup.cacheScope?.userId ?? null, webIdentityClient);
  const railCustomize = useAccountRailPreferences(startup.cacheScope?.userId ?? null, webRailClient, {
    sessionFallback: webRailSessionFallback({ NODE_ENV: process.env.NODE_ENV, NEXT_PUBLIC_E2E_TEST_BYPASS: process.env.NEXT_PUBLIC_E2E_TEST_BYPASS }),
  });

  const connected = chat?.connected ?? true;
  const checklistFacts = useWebFirstRun((s) => s.facts);
  useWebChecklistObservation(connected, windows);
  // Figma 3b.13: the sidebar lists this computer's real terminal tabs, grouped by project (as Electron does).
  const terminalBinding = useWebTerminalBinding();
  const spaceOwnerId = startup.cacheScope?.userId;
  const { spacesController, spacesSnapshot, spaceAuthorityKey } = useWebStudioSpaces(spaceOwnerId, startup.sessionId);
  const bindingRequired = useWebTerminalBindingRequired();
  const computerLabel = useWebStudioComputerLabel(terminalBinding, bindingRequired);
  const terminals = useWebStudioTerminals(terminalBinding, bindingRequired);
  const eventTabs = useWebTerminalEvents(terminalBinding, bindingRequired);
  const closeTerminal = useWebTerminalClose(terminalBinding);
  // WS-1 live cwd: a tab's current folder from the list, overlaid by the events stream once it carries `cwd` events.
  const liveSessions = useMemo(() => {
    const folders = withEventFolders(terminals.sessions, eventTabs);
    return terminalBinding ? folders : mergeTerminalAgentStatus(folders, eventTabs);
  }, [terminals.sessions, eventTabs, terminalBinding]);
  const computer = useMemo(() => webStudioComputer({ id: COMPUTER_ID, label: computerLabel, connected, sessions: liveSessions, projects: terminals.projects, now: Date.now() }), [connected, liveSessions, terminals.projects, computerLabel]);
  // Paired matrix-node machines (spec 2798, Figma 87.x) follow this computer.
  const nodeComputers = useComputeNodeComputers({ enabled: shellFlagLookup(COMPUTE_NODES_FLAG) });
  const showCurrentComputer = Boolean(terminalBinding || !bindingRequired);
  const computers = useMemo(() => [...(showCurrentComputer ? [computer] : []), ...nodeComputers], [computer, nodeComputers, showCurrentComputer]);
  // 5.1 (Figma 3060:17209, t1jb call): the master chat is reached as the first tab, never as a sidebar row.
  // Slice 2: WS-4 agents with their subagents (the sidebar's agent rows and the master chat's "Sees" count).
  const agentsOn = shellFlagLookup(AGENTS_FLAG);
  const agentsInbox = useWebAgentsInbox(agentsOn);
  const sidebarAgents = useWebSidebarAgents(agentsInbox, COMPUTER_ID);
  // WS-4 inline Approve in the Inbox: this document's computer is its own runtime slot, the rest `computer:<slot>`.
  const inboxApprovals = useMemo(() => (agentsInbox ? {
    inbox: agentsInbox, device: "web",
    runtimeSlotOf: (computerId: string) => (computerId === COMPUTER_ID ? webDocumentSlot() : computerId.startsWith("computer:") ? computerId.slice("computer:".length) : null),
  } : null), [agentsInbox]);
  // WS-5: the same rows give a master chat tab its "Matrix" title and Global | computer | project switch, and the
  // global master its "Sees" counts from this Studio's computers, projects and (when on) agents, then the signed-in
  // owner's connectors by name (WS-2 source; not read before sign-in or while master chats are off).
  const masterChatOn = useWebStudioV2Chat() === true;
  const connectors = useStudioConnectors(masterChatOn ? webStudioConnectorsSource() : null, startup.cacheScope?.userId ?? null);
  const { rows: masterRows, chrome: masterChrome } = useMasterChatsChrome({ client: webWs5ChatClient(), enabled: masterChatOn,
    computer: { id: COMPUTER_ID, label: computerLabel },
    projectLabel: (projectId) => terminals.projects.find((project) => project.id === projectId || project.slug === projectId)?.name,
    openChat: (chatId) => studioHost.host.openTab({ kind: "chat", computerId: COMPUTER_ID, chatId }),
    sees: { computers: computers.length, projects: terminals.projects.length, ...(agentsOn ? { agents: sidebarAgents.length } : {}) }, connectors });
  const mastersKey = masterRows.map((row) => `${row.chatId}\u0000${row.title}`).join("\n");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the rows' content: the hook returns a new [] while off
  const masters = useMemo(() => masterRows, [mastersKey]);
  // Each row names this computer, so its row menu (L10.1) acts here only (default limit and clock).
  const chats = useMemo(() => withoutMasterChats(webChats(chat?.conversations ?? [], undefined, undefined, COMPUTER_ID), masters), [chat?.conversations, masters]);
  // Sidebar slice 1b (Figma 97.2): rows come from the owner-global sidebar config (one source per signed-in account);
  // no owner (dev doors) starts on the defaults and keeps changes for this session only. A rejected write keeps the current config.
  const sidebarUi = useUiConfig(useAccountUiConfigSource(startup.cacheScope?.userId ?? null, webUiConfigClient), "sidebar");
  const sidebarConfig = sidebarUi.config;
  const patchSidebar = sidebarUi.patch;
  const patchSidebarConfig = useCallback((patch: Record<string, unknown>) => {
    void patchSidebar(patch).then((result) => { if (!result.ok) console.warn("[studio] sidebar config not saved", result.reason); });
  }, [patchSidebar]);
  // Slice 2: split Terminal tabs with their panes, the read-only Herdr group, and each row's live process (presence).
  const sidebarSplits = useWebSidebarSplits();
  const sidebarHerdr = useWebSidebarHerdr(terminalBinding, bindingRequired);
  const { sidebarComputers, hostedProjection, projectedById } = useMemo(() => {
    const current = sidebarComputerSource({ id: COMPUTER_ID, label: computerLabel, kind: "matrix", connection: connected ? "connected" : "offline", projects: terminals.projects, sessions: liveSessions, now: Date.now() },
      terminalBinding ? undefined : (name) => gatewayTerminalPresence(name, eventTabs, Date.now()));
    const listed = new Map(terminals.sessions.map((session) => [session.name, session]));
    const named = current.terminals.map((terminal) => {
      const session = listed.get(terminal.id);
      const ref = parseTerminalRefKey(terminal.id);
      const tabName = session?.savedTabName ?? session?.title;
      return {
        ...terminal,
        title: webTerminalPaneName(terminal.id, { tabName, cwd: terminal.currentFolder ?? terminal.cwd }),
        ...(ref ? { workspaceTab: { ...ref, tabName } } : {}),
      };
    });
    const listedTerminals = [...named, ...sidebarHerdr.terminals];
    const hostedProjection = terminalBinding
      ? hostedSidebarProjection(listedTerminals, { connected: true, tabs: eventTabs }, Date.now()) : null;
    const projectedById = new Map(hostedProjection?.terminals.map((terminal) => [terminal.id, terminal]));
    return {
      hostedProjection, projectedById,
      sidebarComputers: [
        ...(showCurrentComputer ? [
          { ...current, deviceName: computerLabel, machineId: COMPUTER_ID, terminals: hostedProjection?.terminals ?? listedTerminals, splits: sidebarSplits, herdr: sidebarHerdr.herdr },
        ] : []),
        ...nodeComputers.map((tree) => ({ ...sidebarComputerFromTree(tree), deviceName: tree.label, machineId: tree.id })),
      ],
    };
  }, [connected, terminals.projects, terminals.sessions, liveSessions, eventTabs, sidebarSplits, sidebarHerdr, nodeComputers, terminalBinding, computerLabel, showCurrentComputer]);
  // The synchronous row registry builds its menu from the same inventory as the sidebar.
  useMemo(() => setWebTerminalRowMenuState(COMPUTER_ID, liveSessions, terminals.refresh,
    (name) => (hostedProjection ? hostedProjection.presenceOf(name) : gatewayTerminalPresence(name, eventTabs, Date.now()))?.agent ?? null,
    (name) => hostedProjection ? hostedProjection.presenceOf(name) : gatewayTerminalPresence(name, eventTabs, Date.now()),
    terminalBinding ? (row) => {
      const session = liveSessions.find((item) => item.name === row.id && item.incarnation === row.incarnation);
      const adopted = sidebarHerdr.terminals.find((item) => item.id === row.id && item.incarnation === row.incarnation);
      if (!session && !adopted) return;
      void closeTerminal({ terminalRef: row.id, incarnation: row.incarnation, title: projectedById.get(row.id)?.title ?? session?.title ?? adopted?.title ?? row.id },
        () => openWebTerminalRef(row.id));
    } : undefined), [liveSessions, terminals.refresh, eventTabs, terminalBinding, sidebarHerdr, closeTerminal, hostedProjection, projectedById]);
  // Then by (Status · Folder · Nothing) persists in the sidebar ui-config; an unknown persisted value reads as Status.
  const [sidebarThenBy] = useSidebarThenBy(sidebarConfig.thenBy, patchSidebarConfig);
  // One set of sources feeds the sidebar and the Inbox (slice 1c), so they never disagree.
  const baseSidebarSources = useMemo(() => ({
    computers: sidebarComputers, chats, agents: sidebarAgents, now: Date.now(),
  }), [sidebarComputers, chats, sidebarAgents]);
  const ownerSpaces = useMemo<SidebarOwnerSpaces>(() => {
    const computers: Record<string, SidebarOwnerSpaces["computers"][string]> = {};
    if (terminalBinding) computers[COMPUTER_ID] = { kind: "runtime", runtimeSlot: terminalBinding.target.runtimeSlot };
    return { spaces: spacesSnapshot.spaces, computers };
  }, [spacesSnapshot.spaces, terminalBinding]);
  const spaceItems = useMemo(() => sidebarStudioSpaceFacts(baseSidebarSources, ownerSpaces.computers), [baseSidebarSources, ownerSpaces.computers]);
  const linkTerminal = useSpaceTerminalLink(spacesController, spaceItems, attentionNotify.error);
  const spaceRead = useStudioSpaceMembershipRead(spacesController, spacesSnapshot, spaceItems);
  const spaceMemberships = spaceRead.memberships;
  const spaceActions = useSidebarSpaceActions(spacesController, spacesSnapshot, spaceItems, spaceRead, attentionNotify.error);
  const unnamedSidebarSources = useMemo(() => withSidebarOwnerSpaces(baseSidebarSources, ownerSpaces, spaceItems, spaceMemberships),
    [baseSidebarSources, ownerSpaces, spaceItems, spaceMemberships]);
  // fid-files-office PR facts: this computer's terminals, agents and chats carry their folder's PR (Review, Open PR).
  const prCacheScope = JSON.stringify([startup.cacheScope?.userId ?? null, startup.sessionId ?? null, getGatewayUrl(),
    terminalBinding?.gatewayUrl ?? null, terminalBinding?.generation ?? null]);
  const prSidebarSources = useSidebarPrFacts(unnamedSidebarSources, bindingRequired && !terminalBinding ? null : COMPUTER_ID, prCacheScope);
  // Hamed 15:3x: the owner's computer names (identity store) for every sidebar row and the Inbox.
  const sidebarSources = useNamedSidebarSources(prSidebarSources);
  const documentComputerId = StudioComputerIdSchema.safeParse(`computer:${webDocumentSlot()}`).data ?? COMPUTER_ID;
  // Attention shelves: the owner's snooze, settle and Archive state placed into the sources (inert with no owner).
  const attention = useStudioAttention(startup.cacheScope?.userId ?? null, webAttentionClient, sidebarSources, { defaultComputerId: COMPUTER_ID, notify: attentionNotify });
  const placedSources = attention.sources;
  const sidebar = useMemo(() => buildSidebarModel({ ...sidebarConfig, thenBy: sidebarThenBy }, placedSources, { collapsed }),
    [sidebarConfig, sidebarThenBy, placedSources, collapsed]);
  // ENG-767 (Figma 100.7 / 100.6): Team invitations in the Inbox, the shared tab's pending row and offline presentation.
  const teamSharing = useWebStudioTeamSharing(shellFlagLookup("studio_v2_team_sharing"));
  // Automatic settles (idle days, merged PR) reach the Settled history once per item and activity.
  const settleDerived = attention.settleDerived;
  useEffect(() => { settleDerived(sidebar.settles); }, [settleDerived, sidebar.settles]);
  const sidebarV1 = useWebSidebarV1({
    config: sidebarConfig, sources: placedSources, collapsed, filter: "", patch: patchSidebarConfig,
    ownerSpacesController: spaceAuthorityKey ? spacesController : undefined, onError: attentionNotify.error,
  });
  const selectedComputer = sidebarV1.selectedComputer;
  const rows = sidebarV1.model.rows;
  // ⌘K Go to: computers, spaces and projects with the sidebar's marks (Hamed 2026-12-13).
  const selectSidebarScope = sidebarV1.onSelect;
  const palettePlaces = useMemo(() => studioPalettePlaces(sidebarV1.model, selectSidebarScope), [sidebarV1.model, selectSidebarScope]);
  const chip = { name: "Main", kind: "matrix" as const, connection: connected ? "connected" as const : "offline" as const };
  // Figma 3b.1: Studio terminal panes carry the shared pane header with this computer and the terminal's name.
  const [renameRequest, setRenameRequest] = useState(0);
  const [findRequest, setFindRequest] = useState(0);
  useEffect(() => {
    const onRename = () => setRenameRequest((n) => n + 1);
    window.addEventListener(WEB_TERMINAL_RENAME_EVENT, onRename);
    return () => window.removeEventListener(WEB_TERMINAL_RENAME_EVENT, onRename);
  }, []);
  const refreshTerminals = terminals.refresh;
  const { savePaneTheme } = terminals;
  const studioTerminalsEnabled = shellFlagLookup("studio_v2_terminals");
  const shareRuntimeId = useWebCollaborationRuntimeId(shellFlagLookup("studio_v2_team_org") && shellFlagLookup("studio_v2_team_sharing"));
  const { sessions: listedSessions, projects: listedProjects } = terminals;
  const importedTerminals = sidebarHerdr.terminals;
  const paneConnection = chip.connection;
  const paneChrome = useMemo<StudioPaneChrome>(() => {
    const byName = new Map(listedSessions.map((session) => [session.name, session]));
    const liveByName = new Map(liveSessions.map((session) => [session.name, session]));
    const projectNames = new Map<string, string>();
    for (const project of listedProjects) {
      projectNames.set(project.slug, project.name);
      if (project.id) projectNames.set(project.id, project.name);
    }
    const workspaceNames = new Map<string, string>();
    const importedById = new Map(importedTerminals.map((terminal) => [terminal.id, terminal]));
    for (const session of listedSessions) {
      if (!session.projectId) continue;
      const workspaceId = parseTerminalRefKey(session.name)?.workspaceId;
      const name = projectNames.get(session.projectId);
      if (workspaceId && name) workspaceNames.set(workspaceId, name);
    }
    for (const terminal of importedTerminals) {
      const workspaceId = parseTerminalRefKey(terminal.id)?.workspaceId;
      if (workspaceId && terminal.herdrSpace) workspaceNames.set(workspaceId, terminal.herdrSpace);
    }
    return {
      computer: { name: computerLabel, kind: "matrix", connection: paneConnection },
      titleOf: webTerminalTitleOf(byName, liveByName, importedById, projectedById),
      workspaceNameOf: (workspaceId) => workspaceNames.get(workspaceId) ?? null,
      // A split's new terminal is named after its folder, numbered past the names the sidebar lists.
      terminalNames: () => listedSessions.flatMap((session) => (session.title ? [session.title] : [])),
      // The header names where the terminal is NOW: WS-1's live folder for this incarnation (list + events), else where
      // it started (a project's repo), never the pane tree's default.
      cwdOf: (sessionId) => (sessionId ? terminalFolderNow(liveByName.get(sessionId) ?? byName.get(sessionId)) : null),
      presenceOf: (sessionId) => {
        if (!sessionId) return null;
        const live = hostedProjection ? hostedProjection.presenceOf(sessionId) : gatewayTerminalPresence(sessionId, eventTabs, Date.now());
        if (live) return live;
        const session = byName.get(sessionId);
        return session ? { agent: hostedProjection ? null : session.agent ?? null, status: sessionStatus(session), activity: null } : null;
      },
      renameRequest,
      findRequest,
      terminalBindingGeneration: terminalBinding?.generation,
      endFinalPaneOnClose: studioTerminalsEnabled,
      requestCloseTerminal: terminalBinding ? (target) => {
        const incarnation = byName.get(target.terminalRef)?.incarnation ?? importedById.get(target.terminalRef)?.incarnation;
        void closeTerminal({ ...target, incarnation });
      } : undefined,
      paneOverlay: (sessionId, paneId, windowId) => <WebEndTerminalConfirm terminalRef={sessionId} paneId={paneId} windowId={windowId} />,
      shareControl: shareRuntimeId ? (sessionId) => {
        const session = byName.get(sessionId);
        return session?.incarnation && session.status === "active" ? <StudioWebTerminalSharing terminalId={sessionId}
          version={session.incarnation} runtimeId={shareRuntimeId} name={session.title ?? "Terminal"} computerName={computerLabel} /> : null;
      } : undefined,
      themeOf: studioTerminalsEnabled ? (sessionId) => {
        const session = sessionId ? byName.get(sessionId) : undefined;
        const ref = sessionId;
        const incarnation = session?.incarnation;
        const revision = session?.revision;
        if (!ref || !incarnation || revision === undefined) return undefined;
        const overrideId = session?.themeOverrideId ?? null;
        return {
          overrideId,
          onSelect: (id) => {
            if (id !== overrideId) void savePaneTheme(ref, incarnation, revision, id);
          },
          onEdit: () => openSettings("appearance"),
        };
      } : undefined,
      rename: (sessionId, name) => {
        const revision = byName.get(sessionId)?.revision;
        if (revision === undefined) { toast.error("Couldn't rename this terminal."); return; }
        renameWebTerminal(sessionId, name, revision).then(refreshTerminals, (error: unknown) => {
          console.warn("[studio] terminal rename failed:", error instanceof Error ? error.message : "unknown");
          toast.error("Couldn't rename this terminal. Try again.");
          refreshTerminals();
        });
      },
    };
  }, [listedSessions, listedProjects, liveSessions, importedTerminals, eventTabs, hostedProjection, projectedById, paneConnection, renameRequest, findRequest, terminalBinding, closeTerminal, refreshTerminals, studioTerminalsEnabled, shareRuntimeId, savePaneTheme, openSettings, computerLabel]);
  const tabs = useMemo(() => webTabViews(windows, chip, COMPUTER_ID), [windows, chip.connection, computerLabel]); // eslint-disable-line react-hooks/exhaustive-deps
  const focusedTerminalPanes = useWebPaneSnapshots((state) => state.focusedPanes);
  const studioTabs = useMemo(() => masterChatTabViews(tabs.map((tab) => {
    const window = windows.find(({ id }) => id === tab.id);
    if (!window) return tab;
    const spaceRef = webOwnerSpaceWindowRef(window.path, COMPUTER_ID);
    if (spaceRef) {
      const space = spacesSnapshot.spaces.find(({ id }) => studioScopeToken(`user:${id}`) === spaceRef.params?.space);
      return space ? { ...tab, title: space.name, scope: space.pinned ? [tab.scope, "Pinned"].filter(Boolean).join(" · ") : tab.scope } : { ...tab, title: "Space" };
    }
    if (tab.kind !== "terminal") return tab;
    const pane = focusedTerminalPanes[tab.id];
    if (!pane || window.path !== "__terminal__" || window.sharedTerminalScopeId || window.terminalPersistence === "ephemeral") return tab;
    const presence = paneChrome.presenceOf?.(pane.terminalRef) ?? null;
    const badge = presence?.status === "working" ? "working" as const : presence?.status === "needs-you" ? "needs-you" as const : presence?.status === "done" ? "done" as const : tab.badge;
    return { ...tab, title: paneChrome.titleOf(pane.terminalRef, pane.cwd) ?? tab.title, agent: presence?.agent ?? null, badge };
  // The Chat tab shows the open conversation; a master chat reads "Matrix · <scope>".
  }), (id) => (windows.find((win) => win.id === id)?.path === "__chat__" ? chat?.sessionId : undefined), masters), [tabs, focusedTerminalPanes, paneChrome, windows, chat?.sessionId, masters, spacesSnapshot.spaces]);
  // Every window minimized (e.g. after Web Desktop's "show desktop") still shows a tab: the first one.
  const activeId = focusedWindowId ?? windows.find((w) => !w.minimized)?.id ?? windows[0]?.id ?? null;
  useFocusActivePane(activeId);
  useEffect(() => {
    if (focusedWindowId || !activeId || windows.some((w) => !w.minimized)) return;
    useWindowManager.getState().restoreAndFocusWindow(activeId);
  }, [activeId, focusedWindowId, windows]);
  const activeWindow = windows.find((w) => w.id === activeId);
  const [openedRabbit, setOpenedRabbit] = useState<OpenLibraryRabbit>();
  const rabbitSource = useMemo(() => chat?.agentClient ? {
    id: SHELL_DOCUMENT_SLOT, label: computerLabel,
    client: createRabbitsClient(getShellMatrixClient().computer(SHELL_DOCUMENT_SLOT).rabbits),
  } : undefined, [chat?.agentClient, chat?.authorityKey, computerLabel]);
  const activeRabbit = openedRabbit && openedRabbit.client === chat?.agentClient && openedRabbit.chatId === chat?.sessionId
    && activeWindow?.path === "__chat__" ? openedRabbit : undefined;
  // Hamed 2026-12-13: Files, Apps and Inbox light their own rail item while their tab is active.
  const mainAreaRail = activeWindow?.path === "__file-browser__" ? "files" : activeWindow?.path === WEB_APPS_PATH ? "apps"
    : activeWindow?.path === STUDIO_INBOX_PATH ? "inbox" : null;
  // D68: a tab whose surface declares a home rail (Discover → Team) selects it on activation.
  const activeRef = useWebWindowRef(activeWindow?.path, COMPUTER_ID);
  const activeMeta = tabSurfaceMeta(activeRef);
  const activeRail = activeRabbit ? "rabbits" : libraryBuiltinRail(activeWindow?.path) ?? activeMeta.railId;
  // A home rail that is not on the rail (Tasks) lights More until the owner picks another rail item (3e.5).
  const homeRailOffRail = useFollowTabRail(activeId, activeRail, railPane.select, useRailItemOnRail(shellFlagLookup, railCustomize?.prefs), railPane.activeId);
  // Leaving a rail-bound tab (Apps) for a tab with no rail hands the sidebar back to Studio, unless the owner
  // has since picked another rail.
  const leftRail = useRef<string | null>(null);
  useEffect(() => {
    const left = leftRail.current;
    leftRail.current = activeRail;
    if (left && !activeRail && railPane.activeId === left) railPane.select("studio");
  }, [activeId, activeRail]); // eslint-disable-line react-hooks/exhaustive-deps -- runs on activation only, like useFollowTabRail
  // A full-page surface (Figma 4.3 Agents): no computer sidebar and no tab strip while its window is active.
  const pageActive = activeMeta.page && !settingsTakeover;
  const lastAppWindow = useRef<string | null>(null);
  useEffect(() => { if (activeId && !activeMeta.page) lastAppWindow.current = activeId; }, [activeId, activeMeta.page]);
  const isPageWindow = (path: string) => tabSurfaceMeta(webWindowRef(path, COMPUTER_ID)).page;
  // "Back to app" (4.3): the window shown before the page, else the last other window, else close the page.
  const leavePage = () => {
    const all = useWindowManager.getState().windows;
    const target = all.find((w) => w.id === lastAppWindow.current && !isPageWindow(w.path)) ?? all.filter((w) => !isPageWindow(w.path)).at(-1);
    if (target) activate(target.id);
    else if (activeId) useWindowManager.getState().closeWindow(activeId);
  };
  const backFromPage = () => {
    railPane.select("studio");
    leavePage();
  };
  // The right panel (D22, Tests & CI 3h.3) sees the computer this page is served by and the active terminal's
  // project; until /api/system/info names the computer, no panel tab is bound to a guess.
  const panelComputerId = useWebRuntimeComputerId();
  const panelComputerRef = useRef<string | null>(null);
  const fileAuthorityRef = useRef<string | null>(null);
  useEffect(() => { panelComputerRef.current = panelComputerId; }, [panelComputerId]);
  const activePath = activeWindow?.path;
  const panelScope = useMemo(
    () => {
      if (!panelComputerId || (activeRef?.kind === "project" && activeRef.computerId !== panelComputerId)) return null;
      return webPanelScope({ computerId: panelComputerId, activeWindow: activePath ? { path: activePath } : undefined, openedTerminal, sessions: terminals.sessions,
        builtinProject: () => activeRef?.kind === "project" ? activeRef.projectId : surfaceProjectFor(activeRef) });
    },
    [panelComputerId, activePath, activeRef, openedTerminal, terminals.sessions],
  );
  const projectPathOf = useMemo(() => projectPathsByComputer(panelComputerId ? [{ computerId: panelComputerId, projects: terminals.projects }] : []), [panelComputerId, terminals.projects]);
  const panelContext = useMemo<RightPanelContext | null>(
    () => (panelScope ? rightPanelContextFor(panelScope, projectPathOf, (id, path, at) => studioHost.host.openFile?.(id, path, at)) : null),
    [panelScope, projectPathOf],
  );
  // The active context carries the active tab's project too (the right panel's identity), for actions outside the
  // panel such as L7.1 New folder (WS-9).
  const activeProject = panelContext?.project ?? null;
  // 5.1: "Open Matrix chat" and one palette entry per scope (Global, this computer, the active tab's project), plus
  // New… › Matrix chat.
  const masterProjectRef = activeProject ? activeProject.id ?? activeProject.slug : null;
  const masterProjectName = masterProjectRef ? terminals.projects.find((project) => project.id === masterProjectRef || project.slug === masterProjectRef)?.name ?? masterProjectRef : null;
  useMasterChatCommands(masterChrome, masterProjectRef && masterProjectName ? { id: masterProjectRef, label: masterProjectName } : null);
  // The status bar's branch (Figma section 89): the active terminal's own branch, else its project's default branch.
  const activeSession = activePath === "__terminal__" && openedTerminal ? terminals.sessions.find((session) => session.name === openedTerminal) : undefined;
  const activeBranch = activeTabBranch({ session: activeSession, project: activeProject, projects: terminals.projects });
  useEffect(() => { setActiveContext({ computerId: COMPUTER_ID, projectId: null, tabId: activeId, project: activeProject }); }, [activeId, activeProject]);
  // WS-16 growth surfaces bind to this page's gateway (the selected VM prefix kept) and are registered again, with
  // the banner outlet remounted, for a new signed-in owner, so a previous owner's state or open dialog never carries over.
  const growthScope = `${startup.cacheScope?.userId ?? ""}\u0000${getGatewayUrl()}`;
  useEffect(() => registerGrowthStudioSurfaces(createGatewayGrowthClient({ baseUrl: getGatewayUrl() })), [growthScope]);
  // The status bar counts the computers the sidebar lists: this one plus any paired machine (receipt ws3-51).
  const health = fleetHealth([
    { id: COMPUTER_ID, label: computerLabel, connection: chip.connection, kind: "matrix" as const },
    ...nodeComputers.map((node) => ({ id: node.id, label: node.label, connection: node.connection, kind: node.kind })),
  ], true);

  // Opening or activating a tab here leaves Settings. A focus change alone does not: window focus syncs
  // from the owner's other devices, and Settings must not close under them.
  const openBehind = useCallback((name: string, path: string, retitle = false) => { useWindowManager.getState().openWindow(name, path, 0, { retitle }); }, []);
  const open = useCallback((name: string, path: string, retitle = false) => { setSettingsOpen(false); openBehind(name, path, retitle); }, [openBehind, setSettingsOpen]);
  const activate = (id: string) => { setSettingsOpen(false); useWindowManager.getState().restoreAndFocusWindow(id); };
  const openMatrixChat = useCallback(() => open("Chat", "__chat__"), [open]);
  // Figma 3b.8: the Apps tab opens a picked app as its own tab and keeps itself; Build an app opens Chat.
  const appsActions = useMemo<WebAppsActions>(() => ({
    openApp: (app) => openWebStudioApp(app.path, app.name, { openSettings, open }),
    build: openMatrixChat,
  }), [openSettings, open, openMatrixChat]);
  const openOnboardingChat = useCallback((chatId: string | null) => {
    if (chatId) chat?.switchConversation(chatId);
    openMatrixChat();
  }, [chat, openMatrixChat]);
  // Figma L10.1: right-click a chat row (Rename, Pin, Move to project ›, Fork, Share… | Archive, Delete).
  const openChatRow = useCallback((chatId: string) => { chat?.switchConversation(chatId); openMatrixChat(); }, [chat, openMatrixChat]);
  const masterChatIds = useMemo(() => new Set(masters.map((row) => row.chatId)), [masters]);
  const chatDeleteDialog = useWebStudioChatRowMenu({ chat, computerId: COMPUTER_ID, openChat: openChatRow, masterChatIds });
  const openMatrixModelSettings = useCallback(() => openSettings("agents-providers"), [openSettings]);
  const integration = useWebStudioIntegration({ openSettings, openApp: open });
  // Startup restores (Chat, launch links) open behind Settings, so an early Settings open is not closed under the owner.
  const startupSettled = useWebStudioStartup({ ...startup, openSettings, open: openBehind });
  // 5.1: once the saved layout and the Chat list have loaded, a start with no Chat window shows the master chat first.
  const globalMasterId = masters.find((row) => row.scope === "global")?.chatId ?? null;
  useWebMasterChatFirst({ startupSettled, masterChatId: globalMasterId, chat });
  const close = (id: string) => useWindowManager.getState().closeWindow(id);
  // Project Chat's file, preview and MCP-settings handoffs (Web Desktop supplies the same from Desktop.tsx).
  const projectNavigation = useMemo(() => ({
    openFiles: () => openWebStudioApp("__file-browser__", "Files", { openSettings, open }),
    openPreview: () => openWebStudioApp("__preview-window__", "Preview", { openSettings, open }),
    openMcpSettings: () => openSettings("integrations"),
    mcpSettingsOpen: settingsOpen,
  }), [open, openSettings, settingsOpen]);

  useEffect(() => studioHost.bind({
    openTab(ref, options) {
      if (ref.kind === "builtin") {
        const path = webBuiltinWindowPath(ref);
        if (path === ref.path) rememberWebBuiltinRef(ref);
        open(options?.title ?? ref.path.replaceAll("_", ""), path, Boolean(options?.title));
      }
      else if (ref.kind === "app") open(options?.title ?? ref.path, ref.path);
      else if (ref.kind === "project") {
        const path = webHostedProjectWindowPath(ref);
        if (path) open(options?.title ?? "Project", path, Boolean(options?.title));
      }
      // ENG-767: one window per shared scope; its path carries the ref (a reload restores it), a newer generation updates it.
      else if (ref.kind === "shared") openWebSharedWindow(ref, options?.title ?? "Shared item", open);
      else if (ref.kind === "chat") { chat?.switchConversation(ref.chatId); open("Chat", "__chat__"); }
      else if (ref.kind === "terminal") open("Terminal", "__terminal__");
    },
    openFile(computerId, path) {
      // Web serves one computer: a file on another computer never opens here at the same path.
      if (computerId !== panelComputerRef.current) {
        console.warn("[studio] openFile for another computer is not available on Web");
        toast.error("That file is on another computer.");
        return;
      }
      const authority = fileAuthorityRef.current;
      if (!authority) { open("Files", "__file-browser__"); return; }
      usePreviewWindow.getState().openFile(path, { authority, mode: "source", focus: true });
      open("Preview", "__preview-window__");
    },
    openSettings(pageId, options) {
      // A named page opens that page (Studio ids, as on Electron; e.g. 'runtime' is Web's Computers). Unknown or
      // absent ids open Settings generically.
      const section = pageId ? settingsSectionForPage(pageId) : null;
      if (section && isSettingsSectionId(section)) openSettings(section, options);
      else openSettings();
    },
    openRightPanel(tab) {
      const rightPanel = useWebStudioShell.getState().layout.rightPanel;
      useWebStudioShell.getState().setLayout({ rightPanel: { ...rightPanel, open: true, tab } });
    },
  }), [chat, openSettings]);
  useEffect(() => {
    if (startupSettled) consumeWebCreatedFolder(terminalBinding);
  }, [startupSettled, terminalBinding]);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "?" && !event.metaKey && !event.ctrlKey && !isTypingTarget(event.target)) {
      event.preventDefault();
      setSheetOpen(true);
    }
  });
  // Herdr keys on Web, in the capture phase so they work while a terminal has focus: F2 rename, ⌘F find (macOS),
  // and ⌥⇧T / ⌥⇧W / ⌥⇧N in place of ⌘T / ⌘W / ⌘N, which the browser keeps (WEB_STUDIO_TERMINAL_KEYS).
  const onTerminalKey = useEffectEvent((event: KeyboardEvent) => {
    const action = webStudioTerminalKey(event, isMacPlatform());
    if (!action) return;
    const inTerminal = activeWindow?.path === "__terminal__";
    if ((action === "rename" || action === "find" || action === "close" || action === "end-terminal") && !inTerminal) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === "rename") setRenameRequest((n) => n + 1);
    else if (action === "find") setFindRequest((n) => n + 1);
    else if (action === "new-terminal") startHere();
    else if (action === "new-chat") newChat();
    else if ((action === "close" || action === "end-terminal") && activeWindow && !event.repeat) closeStudioFocusedPane(activeWindow.id, action === "end-terminal");
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onTerminalKey(event);
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, []);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const openRow = useCallback((row: SidebarRow) => {
    // Settle-on-visit: opening a done item settles it (a no-op when nothing changed since).
    attention.visitRow(row);
    // WS-4/D63: another computer's agent row opens on that computer; this computer's rows open by ref.
    if (openWebStudioAgentRow(row, COMPUTER_ID)) return;
    if (row.type === "session") { setOpenedTerminal(row.session.id); openWebTerminalRef(row.session.id); }
    else if (row.type === "chat") openChatRow(row.chat.id);
  }, [attention, openChatRow]);
  // 6.5: the last 3 active Terminal tabs stay attached so switching back is instant; the rest suspend.
  const terminalTabIds = useMemo(() => windows.filter((win) => win.path.startsWith("__terminal__")).map((win) => win.id), [windows]);
  const warmTerminals = useWarmTerminalTabs(activeId ?? null, terminalTabIds);
  const selectedTerminalKey = openedTerminal && activeWindow?.path === "__terminal__" ? sidebarTerminalKey(COMPUTER_ID, openedTerminal) : null;
  const selectedChatKey = activeWindow?.path === "__chat__" && chat?.sessionId ? sidebarChatKey(chat.sessionId) : null;
  const selectedSidebarKey = selectedTerminalKey ?? selectedChatKey ?? sidebarSelectedFolderKey(rows, activeRef, placedSources);
  // Herdr Cmd+] / Cmd+[: next / previous terminal in sidebar order, also while a terminal has focus.
  useTerminalNavigationKeys(sidebarV1.model.terminalRows, selectedTerminalKey, openRow);
  useNextNeedingYouCommand(rows, selectedTerminalKey, openRow, toast);
  // Slice 1c (Figma 97.9): the Inbox tab reads the sidebar's sources and opens rows like a sidebar click.
  // The filter lists every Matrix computer on the account, not only the ones this sidebar lists.
  const accountAuthority = JSON.stringify([startup.cacheScope?.userId, startup.sessionId]);
  const accountInventory = useWebAccountComputerInventory(accountAuthority);
  const documentSlot = terminalBinding?.target.runtimeSlot ?? webDocumentSlot();
  const accountComputers = useMemo(() => webAccountComputers(accountInventory, documentSlot, COMPUTER_ID), [accountInventory, documentSlot]);
  // WS-1 Open logs and Restart reach the computer this document serves; a restarted tab opens like a sidebar click.
  const refreshTerminalsRef = useRef(refreshTerminals);
  useEffect(() => { refreshTerminalsRef.current = refreshTerminals; }, [refreshTerminals]);
  const inboxTerminalOps = useMemo(() => {
    const ops = webInboxTerminalOps((terminalRef) => { setOpenedTerminal(terminalRef); openWebTerminalRef(terminalRef); refreshTerminalsRef.current(); });
    return (computerId: string) => (computerId === COMPUTER_ID ? ops : null);
  }, []);
  // One object while its inputs hold (WS-3 react-doctor): a fresh value would re-render every Inbox consumer.
  const inboxHost = useMemo<StudioInboxHost>(() => ({
    sources: placedSources, onOpen: (item) => openRow(item.row), attention, idleShelfDays: sidebarConfig.idleShelfDays, notify: attentionNotify, accountComputers,
    openExternal: openWebExternal, approvals: inboxApprovals, terminalOps: inboxTerminalOps,
    // ui-review (97.6 P2): no false all-clear before the first list answer.
    ready: terminals.loaded,
    invitations: teamSharing.invitations,
  }), [placedSources, openRow, attention, sidebarConfig.idleShelfDays, accountComputers, inboxApprovals, inboxTerminalOps, terminals.loaded, teamSharing.invitations]);
  const launch = libraryLaunch(sidebarV1.selection, ownerSpaces, COMPUTER_ID);
  const projectForChat = (id: string) => terminals.projects.find(project => !project.archivedAt && (project.id === id || project.slug === id));
  const openLibraryChat = (projectId?: string) => {
    void chat?.newChat(projectId);
    setLibraryDraftId(crypto.randomUUID());
    open("Chat", "__chat__");
  };
  const newChat = () => {
    const scope = sidebarV1.selection;
    if (launch?.computerId !== COMPUTER_ID) { toast.error("Open this computer to start a chat."); return; }
    const projectId = scope.kind === "project" ? scope.id : launch.folder
      ? sidebarComputers.find(c => c.id === COMPUTER_ID)?.projects.find(p => p.folder === launch.folder)?.id : undefined;
    const project = projectId ? projectForChat(projectId) : undefined;
    if (project) openLibraryChat(project.id ?? project.slug);
    else if (scope.kind === "project" || launch.folder) { toast.error("Open this project on its computer to start a chat."); return; }
    else openLibraryChat();
  };
  // New terminal starts a new one in the Terminal tab, not the one that tab last showed.
  const newTerminal = useCallback(() => { open("Terminal", "__terminal__"); openNewWebTerminal(); }, [open]);
  // A project row's "+" › New terminal opens in that project's own workspace (L5.1).
  const newTerminalInProject = (project: { id: string; name: string }) => {
    const match = terminals.projects.find((p) => !p.archivedAt && (p.id === project.id || p.slug === project.id));
    if (!match) { toast.error("Open this project on its computer to start a terminal."); return; }
    void openWebTerminalInProject(match).then((ref) => { if (!ref) toast.error("Couldn't start a terminal in this project. Try again."); });
  };
  // Slice 1d (Figma 99.2; Hamed 14:4x: projects are folders): New folder and Open folder… › From a Git URL open the
  // sidebar's inline create row at the place whose "+" was used (the tab-strip New… uses this computer's home).
  const [inlineCreate, setInlineCreate] = useState<{
    place: InlineCreatePlace; initialMode: InlineCreateModeId; spaceMode?: InlineCreateMode;
    spaceAuthority?: string; restoreFocus?: () => void;
  } | null>(null);
  const inlineModes = useMemo(() => webInlineCreateModes(COMPUTER_ID, computerLabel), [computerLabel]);
  const focusedComputer = activeRef && "computerId" in activeRef ? activeRef.computerId : undefined;
  const folderBrowser = useWebStudioFolderBrowser({
    account: accountInventory, sidebar: sidebarComputers, documentAlias: COMPUTER_ID, documentBinding: terminalBinding,
    ownerId: startup.cacheScope?.userId ?? undefined, covered: settingsOpen,
    scopeKey: JSON.stringify([accountAuthority, sidebarV1.selection, activeId, activeWindow?.path, activeRef]),
    preferredComputerId: selectedComputer ?? focusedComputer ?? terminalBinding?.computerId,
    preferredIsDocumentAlias: Boolean(selectedComputer || (focusedComputer && activeRef?.kind !== "project")),
  });
  // Figma 99.1 folder page (fid-team): this computer's folder metadata, WS-9's Files tab, live terminals and actions.
  const folderHost = useMemo(() => createWebFolderPageHost({
    thisComputerId: COMPUTER_ID, thisComputerName: computerLabel, open,
    openNew: (computerId, path) => setInlineCreate({ place: { computerId, parentFolder: path }, initialMode: "folder" }),
    openChat: chat ? openChatRow : undefined,
    browseFolders: folderBrowser.browseFolders,
  }), [open, chat, openChatRow, folderBrowser.browseFolders]);
  // Slice 5 (Figma 97.3, 97.5): the space and computer pages read the sidebar's sources and open rows like a sidebar
  // click; a group header's ↗ opens them, and a project/folder header's ↗ opens the folder page (fid-team).
  const scopeOpener = useMemo(() => studioScopeOpener(placedSources, { openFolder: openFolderPage }), [placedSources]);
  // Right-click a space: Colour and Rename… (Hamed 2026-12-13).
  const resolveSpaceProjectRepo = useMemo(() => createWebSpaceProjectRepoResolver(terminalBinding, spaceOwnerId), [terminalBinding, spaceOwnerId]);
  const spaceRowMenu = useMemo(() => studioSpaceRowMenu({ controller: spaceAuthorityKey ? spacesController : undefined,
    computers: ownerSpaces.computers, resolveProjectRepo: resolveSpaceProjectRepo,
    openScope: (scope) => scopeOpener.open(scope), onError: attentionNotify.error }), [spaceAuthorityKey, spacesController, scopeOpener, ownerSpaces.computers, resolveSpaceProjectRepo]);
  // ENG-767: a project or folder group header's folder, for its row menu's Share… (both flags; never home).
  const rowFolderFor = useCallback((scope: SidebarScope) => studioScopeFolderTarget(scope, placedSources), [placedSources]);
  const shareFolder = useMemo(() => studioFolderShareOpener(shellFlagLookup), [shellFlagLookup]);
  const openCreatedSpace = useCallback((space: StudioSpace) => {
    selectSidebarScope({ kind: "space", id: `user:${space.id}` });
    openStudioSpacePage({ spaceId: `user:${space.id}`, computerId: COMPUTER_ID, title: space.name });
  }, [selectSidebarScope]);
  const spacesReady = !!spaceAuthorityKey && spacesSnapshot.status === "ready";
  const createActionsForSpace = useMemo(() => spacesReady && spaceAuthorityKey ? createStudioSpacePageInlineActions({
    controller: spacesController, authorityKey: spaceAuthorityKey,
    folderAction: (folder, isScopeCurrent) => createWebSpaceFolderAction(folder, {
      binding: terminalBinding, ownerId: spaceOwnerId, computerId: COMPUTER_ID, computerLabel: computerLabel,
    }, isScopeCurrent),
    onCreated: openCreatedSpace,
  }) : undefined, [spacesController, spacesReady, spaceAuthorityKey, terminalBinding, spaceOwnerId, openCreatedSpace, computerLabel]);
  const scopeHost = useMemo<StudioScopePageHost>(() => ({
    // ui-review P2: until the first list answer, a missing space/computer is "loading", not "gone".
    ready: terminals.loaded,
    sources: placedSources, config: { ...sidebarConfig, thenBy: sidebarThenBy }, onOpen: openRow, attention, notify: attentionNotify,
    wrapRow: (row, element) => <RegistryRowMenu row={row} isFlagOn={shellFlagLookup} folderFor={rowFolderFor} spaceActions={spaceActions}>{element}</RegistryRowMenu>,
    openFolder: openFolderPage,
    ...(shareFolder ? { shareFolder } : {}),
    // Web starts terminals on the computer it serves; in a space's project folder through the folder page's opener.
    canStartTerminal: (computerId) => computerId === COMPUTER_ID,
    newTerminal: ({ computerId, folder }) => {
      if (folder !== undefined && folderHost.openTerminal) folderHost.openTerminal(computerId, folder);
      else newTerminal();
    },
    openScope: scopeOpener.open,
    createActionsForSpace,
    ownerSpacesController: spaceAuthorityKey ? spacesController : undefined,
    resolveSpaceProjectRepo,
    // Page rows offer the Inbox's row actions (Approve, Open logs, Restart, Reply, Open PR) from the same adapters.
    rowActions: inboxHost,
  }), [terminals.loaded, placedSources, sidebarConfig, sidebarThenBy, openRow, attention, shellFlagLookup, rowFolderFor, shareFolder, folderHost, newTerminal, scopeOpener, inboxHost, createActionsForSpace, spacesController, spaceAuthorityKey, resolveSpaceProjectRepo, spaceActions]);
  const openInline = (computerId: string, initialMode: InlineCreateModeId, project?: { id: string }) => {
    const folder = project ? sidebarComputers.find((entry) => entry.id === computerId)?.projects.find((entry) => entry.id === project.id)?.folder : null;
    setInlineCreate({ place: { computerId, parentFolder: folder ?? "" }, initialMode });
  };
  const openInlineSpace = (options?: { computerId?: string; project?: { id: string }; restoreFocus?: () => void }) => {
    if (!spacesReady || !spaceAuthorityKey) return;
    const scoped = options?.computerId ?? (ownerSpaces.computers[COMPUTER_ID] ? COMPUTER_ID : undefined);
    const computer = scoped ? ownerSpaces.computers[scoped] : undefined;
    if (scoped && !computer) return;
    const folder = options?.project ? sidebarComputers.find((entry) => entry.id === scoped)?.projects.find((project) => project.id === options.project?.id)?.folder : undefined;
    if (options?.project && (folder == null || !isHomeRelativeFolderPath(folder))) return;
    const spaceMode = createStudioSpaceInlineMode({
      controller: spacesController,
      scope: computer ? {
        placement: { kind: "computer", computer },
        ...(folder != null && isHomeRelativeFolderPath(folder) ? { linkedProject: { folder: { computer, path: folder } } } : {}),
      } : undefined,
      isScopeCurrent: scoped ? () => !!terminalBinding && !terminalBinding.signal.aborted && getGatewayUrl() === terminalBinding.documentGatewayUrl : undefined,
      onCreated: openCreatedSpace,
    });
    setInlineCreate({
      place: { computerId: scoped ?? COMPUTER_ID, parentFolder: folder ?? "" }, initialMode: "space",
      spaceMode, spaceAuthority: spaceAuthorityKey, restoreFocus: options?.restoreFocus,
    });
  };
  // Figma L7.1. Web binds ⌥⇧N/⌥⇧T (the browser keeps ⌘N/⌘T).
  // Figma 25.1 (t1jb): New… › New terminal opens the chooser for this document's computer.
  const terminalChooser = useWebTerminalChooser({ onManage: openMatrixModelSettings, onPlainShell: newTerminal });
  // Item 7: the bound computer's row "+" opens the chooser; New chat / New folder / From a Git URL sit under it.
  const rowTerminalChooser = useWebRowTerminalChooser({ onManage: openMatrixModelSettings, thisComputerId: COMPUTER_ID });
  const [projectSession, setProjectSession] = useState(false);
  const pageAgent = useLibraryAgentLaunch(message => toast.error(message));
  function launchLibraryPage(kind: LaunchKind, target: PageLaunchTarget) {
    const id = target.computerId ?? target.checkout?.computerId;
    const path = target.path ?? target.checkout?.path;
    const place = target.row.scope;
    const currentBinding = terminalBinding && !terminalBinding.signal.aborted
      && terminalBinding.documentGatewayUrl === getGatewayUrl();
    if ((id !== COMPUTER_ID && (id !== terminalBinding?.computerId || !currentBinding)) || (bindingRequired && !currentBinding)) {
      toast.error("Open the folder on its computer to start a session.");
      return;
    }
    if (target.newWorktree) { toast.error("Create a worktree on this computer first."); return; }
    if (kind === "chat") {
      const projectId = place.kind === "project" ? place.id
        : sidebarComputers.find(entry => entry.id === COMPUTER_ID)?.projects.find(entry => entry.folder === path)?.id;
      const project = projectId ? projectForChat(projectId) : undefined;
      if ((place.kind === "project" || path) && !project) { toast.error("Chat is unavailable in this folder."); return; }
      openLibraryChat(project?.id ?? project?.slug);
      return;
    }
    if (kind === "agent") {
      if (!path) pageAgent.open(rowTerminalChooser(id ?? COMPUTER_ID)?.source() ?? null);
      else toast.error("This computer can start a terminal in the folder.");
      return;
    }
    const created = place.kind === "space" ? linkTerminal(place.id, COMPUTER_ID) : undefined;
    if (path === undefined && !created) { newTerminal(); return; }
    if (path && !isHomeRelativeFolderPath(path)) { toast.error("Open this checkout on its computer first."); return; }
    void openWebTerminalInFolder(path ?? "", "", created).then(opened => {
      if (!opened) toast.error("Could not start a terminal here.");
    }).catch((error: unknown) => {
      console.warn("[studio] Folder terminal failed", error instanceof Error ? error.name : "UnknownError");
      toast.error("Could not start a terminal here.");
    });
  }
  const pageSlots = libraryPageSlots({
    spaces: { controller: spacesController, computers: ownerSpaces.computers, facts: spaceItems },
    lastComputerId: COMPUTER_ID,
    projectFor(row) {
      if (!terminalBinding || terminalBinding.signal.aborted || row.scope.kind !== "project") return null;
      const { computerId, signal, generation } = terminalBinding;
      if (row.scope.computerId !== COMPUTER_ID && row.scope.computerId !== computerId) return null;
      const id = StudioProjectIdSchema.safeParse(projectForChat(row.scope.id)?.id ?? row.scope.id).data;
      if (!id) return null;
      return { id, host: {
        catalog: { key: JSON.stringify([spaceOwnerId, computerId, generation]), computerId, signal,
          readProject(projectId, request) {
            if (projectId !== id) return Promise.reject(new StudioProjectCheckoutError("wrong_target"));
            return readWebHostedProject(terminalBinding, { computerId, projectId }, request);
          },
        },
        computerFor: value => value === computerId ? { name: computerLabel } : null,
        cloneBindingFor: () => null,
        openCheckout: (checkout, request) => {
          if (!request?.aborted && !signal.aborted && checkout.computerId === computerId) {
            openFolderPage({ computerId: COMPUTER_ID, path: checkout.path });
          }
        },
      } };
    },
    onLaunch: launchLibraryPage,
    onProjectComplete: refreshTerminals,
    onProjectSession(signal) {
      setProjectSession(true);
      folderBrowser.controller.open({ signal });
      return () => {
        folderBrowser.controller.close(false);
        setProjectSession(false);
      };
    },
  });
  const startHere = () => {
    const row = [...sidebarV1.model.sections.flatMap(section => section.rows), ...(sidebarV1.model.spaces ?? [])]
      .find(row => studioSidebarV1ScopeKey(row.scope) === studioSidebarV1ScopeKey(sidebarV1.selection));
    const preferred = row && readLibraryStart(spaceOwnerId, row, spacesSnapshot.temporary);
    if (row && preferred) { launchLibraryPage("terminal", { row, ...preferred }); return; }
    if (launch?.computerId !== COMPUTER_ID) { toast.error("Open this computer to start a terminal."); return; }
    const scope = sidebarV1.selection;
    if (scope.kind === "project") {
      if (scope.computerId !== COMPUTER_ID) { toast.error("Open this project's computer first."); return; }
      newTerminalInProject({id:scope.id, name:sidebarV1.model.label});
      return;
    }
    if (scope.kind === "space" && scope.id.startsWith("user:")) {
      if (!terminalBinding || terminalBinding.signal.aborted || (launch.folder && !isHomeRelativeFolderPath(launch.folder))) {
        toast.error("Open the linked computer to start a terminal.");
        return;
      }
      void openWebTerminalInFolder(launch.folder ?? "", "", linkTerminal(scope.id, COMPUTER_ID)).then(opened => {
        if (!opened) toast.error("Couldn’t start a terminal in this Space.");
      });
      return;
    }
    newTerminal();
  };
  const newMenu = useNewMenuSections({
    isFlagOn: shellFlagLookup, newChat: { run: newChat, shortcut: "Alt+Shift+N" }, newTerminal: { run: startHere, shortcut: "Alt+Shift+T",
      chooser: sidebarV1.selection.kind === "project" || sidebarV1.selection.kind === "space" ? undefined : terminalChooser },
    newSpace: spacesReady ? { run: () => openInlineSpace() } : undefined,
    newFolder: { run: () => openInline(COMPUTER_ID, "folder") },
    openFolder: {
      choose: { run: folderBrowser.openDefault },
      fromGitUrl: { run: () => openInline(COMPUTER_ID, "git-url") },
    },
  });
  const agentEnabled = useShellMatrixAgentEnabled();

  // Studio's palette (3b.9–3b.11), sidebar, right panel, tab N, view switch and registered command keys, captured
  // before a focused terminal (t14m). The hook prevents what it handles, so the shell's global handler (which skips
  // prevented events) never opens the Desktop palette here.
  const [paletteOpen, setPaletteOpen] = useState(false);
  const folderBrowserOpen = folderBrowser.controller.request !== null;
  const togglePalette = useEffectEvent(() => {
    if (!folderBrowserOpen) setPaletteOpen((current) => !current);
  });
  useStudioChordKeys({
    isFlagOn: shellFlagLookup,
    palette: () => { if (!folderBrowserOpen) setPaletteOpen((current) => !current); },
    sidebar: () => setLayout({ sidebarCollapsed: !useWebStudioShell.getState().layout.sidebarCollapsed }),
    rightPanel: () => {
      const rp = useWebStudioShell.getState().layout.rightPanel;
      setLayout({ rightPanel: { ...rp, open: !rp.open } });
    },
    view: onViewChange,
    tab: (index) => {
      const list = useWindowManager.getState().windows;
      const target = index === 9 ? list.at(-1) : list[index - 1];
      return target ? () => activate(target.id) : null;
    },
  });
  // Off macOS bare Ctrl+K is a focused terminal's (kill-line). Anywhere else in Studio it still opens Studio's
  // palette, never the Desktop palette that the shell's global handler would open.
  useEffect(() => {
    const onCapture = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isMacPlatform() || !matchesShortcut(event, "Ctrl+K", false)) return;
      if (event.target instanceof Element && event.target.closest(".xterm, [data-terminal]")) return;
      event.preventDefault();
      togglePalette();
    };
    window.addEventListener("keydown", onCapture, true);
    return () => window.removeEventListener("keydown", onCapture, true);
  }, []);
  const registeredPaletteActions = useStudioCommandItems(shellFlagLookup);
  const activePaletteTerminal = activeWindow?.path === "__terminal__" && !activeWindow.sharedTerminalScopeId ? activeWindow.id : null;
  const activePaletteProject = activeProject && panelScope?.computerId === panelComputerId
    ? terminals.projects.find((project) => project.id === activeProject.id || project.slug === activeProject.slug) : null;
  const paletteActions = studioPaletteActions(registeredPaletteActions, {
    newTerminal: sidebarV1.selection.kind === "all" && activePaletteProject
      ? { run: () => newTerminalInProject({ id: activePaletteProject.id ?? activePaletteProject.slug, name: activePaletteProject.name }), context: `in ${activePaletteProject.name}` }
      : { run: startHere, shortcut: "Alt+Shift+T" },
    newChat: { run: newChat, shortcut: "Alt+Shift+N" },
    splitRight: activePaletteTerminal ? { run: () => splitStudioFocusedPane(activePaletteTerminal), shortcut: studioShortcut("terminal.split-right") } : undefined,
    switchComputer: { run: () => window.location.assign("/runtime"), context: computerLabel },
    settings: { run: () => openSettings() },
  });
  const paletteInventory = useMemo(() => studioPaletteInventory(placedSources, COMPUTER_ID, {
    canOpenTerminal: (id) => id === COMPUTER_ID,
    openTerminal: (_id, terminal, split) => {
      setSettingsOpen(false);
      if (split) openWebTerminalBeside(terminal.id);
      else { setOpenedTerminal(terminal.id); openWebTerminalRef(terminal.id); }
    },
    openChat: openChatRow,
    chatProject: (id) => chat?.conversations.find((entry) => entry.id === id)?.canonicalRecord?.projectId,
  }), [placedSources, chat?.conversations, openChatRow, setSettingsOpen]);
  // An already open Terminal window may predate the sidebar inventory or have no retained session ref.
  const openWithoutRef = windows.find((win) => win.path === "__terminal__" && !win.sharedTerminalScopeId
    && win.terminalPersistence !== "ephemeral" && (!openedTerminal || !paletteInventory.searchItems.some(({ id }) => id === `terminal:${COMPUTER_ID}:${openedTerminal}`)));
  const paletteWindow = openWithoutRef ? [{
    id: `window:${openWithoutRef.id}`, label: openWithoutRef.title, icon: STUDIO_KIND_ICONS.terminal,
    context: computerLabel, run: () => activate(openWithoutRef.id),
  }] : [];
  const computerPage = scopePageToken(activeRef, STUDIO_COMPUTER_PAGE_PATH, "computer");
  const fileSearchComputerId = selectedComputer === COMPUTER_ID ? panelComputerId : selectedComputer ?? panelScope?.computerId;
  const paletteFilesComputer = panelComputerId && fileSearchComputerId === panelComputerId
    && (!computerPage || computerPage === studioScopeToken(COMPUTER_ID) || computerPage === studioScopeToken(panelComputerId))
    ? webPanelComputer(panelComputerId) : null;
  const viewMenu = (
    <StudioViewMenu
      currentView="studio"
      agentMark={agentEnabled ? <ShellRabbitMark part="rabbit" /> : undefined}
      onViewChange={onViewChange}
      onManageViews={() => openSettings("views-plugins")}
      loadViews={shellFlagLookup("studio_v2_api") ? loadInstalledViews : undefined}
    />
  );

  const railPage = libraryRailPage(settingsTakeover ? "settings" : mainAreaRail ?? activeRail ?? railPane.activeId);
  const railSidebar = railPage === "settings" ? <div ref={setSettingsSidebarSlot} className="st-settings-slot" />
    : railPage === "files" ? <FilesSidebarSlot />
    : railPage === "rabbits" ? <LibraryRabbitSidebar key={chat?.authorityKey} client={chat?.agentClient} computer={computerLabel}
      source={rabbitSource} current={activeRabbit?.agent.id}
      isCurrent={chat?.isCurrentAuthority} onOpen={rabbit => { setOpenedRabbit(rabbit); openChatRow(rabbit.chatId); }} />
    : railPane.pane && railPane.pane.railId === railPage ? <RailPaneHost pane={railPane.pane} />
    : railPage === "apps" ? <AppsSidebarPane source={createWebAppsPaneSource(studioHost.host)} /> : null;

  return (
    <WebProjectAgentContextNavigation.Provider value={projectNavigation}>
    <div className="st-studio-root" data-testid="web-studio">
      <LibraryShell
        {...pageSlots}
        browser
        account={spaceOwnerId}
        model={sidebarV1.model}
        selection={sidebarV1.selection}
        onSelect={selectSidebarScope}
        tabs={studioTabs}
        activeId={activeId}
        onActivate={activate}
        onClose={close}
        onNew={startHere}
        onNewChat={newChat}
        agentSource={() => launch?.computerId === COMPUTER_ID && !launch.folder
          && sidebarV1.selection.kind !== "project" ? rowTerminalChooser(COMPUTER_ID)?.source() ?? null : null}
        chatDraft={chat?.setChatProject && libraryDraftId && activeWindow?.path === "__chat__" && !chat.sessionId ? {
          id: libraryDraftId,
          placement: { computerId: COMPUTER_ID, projectId: chat.chatProjectId ?? null,
            spaceId: sidebarV1.selection.kind === "space" ? sidebarV1.selection.id : null },
          render: state => <WebLibraryDraft key={state.draft.id} state={state} chat={chat} computerId={COMPUTER_ID}
            spaces={{ controller: spacesController, computers: ownerSpaces.computers }}
            projectIdFor={id => projectForChat(id)?.id}
            onStarted={() => setLibraryDraftId(current => current === libraryDraftId ? undefined : current)} onTerminal={startHere} />,
        } : undefined}
        newMenu={newMenu}
        onOpen={openRow}
        openScope={scopeOpener.open}
        canOpen={scopeOpener.canOpen}
        folder={{ controller: folderBrowser.controller, host: folderBrowser.host }}
        spacesController={spacesController}
        spacesState={spacesSnapshot.status}
        temporarySpaces={spacesSnapshot.temporary}
        startTemporarySpaces={spacesSnapshot.canStartTemporary ? spacesController.startTemporary : undefined}
        overlay={<>{pageAgent.overlay}<StudioPalette
        open={paletteOpen && !folderBrowserOpen}
        onOpenChange={setPaletteOpen}
        recent={[...paletteWindow, ...paletteInventory.recent].slice(0, 3)}
        searchItems={[...paletteWindow, ...paletteInventory.searchItems]}
        files={paletteFilesComputer ? {
          computer: paletteFilesComputer,
          scopeKey: growthScope + "\u0000" + (startup.sessionId ?? ""),
          openFile: (id, path) => studioHost.host.openFile?.(id, path),
        } : null}
        actions={paletteActions}
        places={palettePlaces}
        computerLabel={computerLabel}
        fallback={{ terminalContext: computerLabel, runInTerminal: newTerminal, askMatrix: newChat }}
        /></>}
        onSearchStudio={() => { if (!folderBrowserOpen) setPaletteOpen(true); }}
        isAppsTab={id => windows.some(win => win.id === id && (activeRabbit && id === activeId || win.path === MATRIX_STORE_BUILTIN_PATH || libraryBuiltinRail(win.path)
          || libraryRailPage(tabSurfaceMeta(webWindowRef(win.path, COMPUTER_ID)).railId)))}
        tabRef={id => webWindowRef(windows.find(win => win.id === id)?.path ?? "", COMPUTER_ID)}
        sessionKey={id => {
          if (id === activeId && selectedSidebarKey) return selectedSidebarKey;
          const win = windows.find(item => item.id === id);
          if (win?.path === "__chat__" && chat?.sessionId) return sidebarChatKey(chat.sessionId);
          if (win?.path !== "__terminal__" || win.sharedTerminalScopeId || win.terminalPersistence === "ephemeral") return;
          const terminal = focusedTerminalPanes[id]?.terminalRef ?? openedTerminal;
          return terminal ? sidebarTerminalKey(COMPUTER_ID, terminal) : undefined;
        }}
        create={{
          Computers: () => open("Computers", "__computers__"), Projects: folderBrowser.openDefault,
          Spaces: spacesReady ? () => openInlineSpace() : undefined,
        }}
        inventory={() => {
          const all = buildStudioSidebarV1(sidebarConfig, placedSources, STUDIO_SIDEBAR_ALL, {});
          return [...all.rows, ...all.terminalRows];
        }}
        rowMenu={spaceActions.sections}
        wrapSessionRow={(row, content, revealWorkspace) => <LibrarySessionRowMenu row={row} flags={shellFlagLookup} folderFor={rowFolderFor} revealWorkspace={revealWorkspace}
          sections={spaceActions.sections(row)}>{content}</LibrarySessionRowMenu>}
        scopeMenu={spaceRowMenu}
        collapsed={layout.sidebarCollapsed}
        sidebarWidth={layout.sidebarWidth}
        onSidebarWidthChange={sidebarWidth => setLayout({ sidebarWidth })}
        onToggleSidebar={() => setLayout({ sidebarCollapsed: !layout.sidebarCollapsed })}
        onSplit={activePaletteTerminal ? () => splitStudioFocusedPane(activePaletteTerminal) : undefined}
        brand={viewMenu}
        rail={<LibraryRail activeId={settingsTakeover ? "settings" : mainAreaRail ?? (pageActive && activeRail ? activeRail : homeRailOffRail ?? railPane.activeId)}
          isFlagOn={shellFlagLookup} customize={railCustomize} onSelect={id => {
            const stillOnPage = (useWindowManager.getState().focusedWindowId ?? activeId) === activeId;
            if (pageActive && stillOnPage && id !== activeRail && id !== "apps" && id !== "settings" && id !== "files") leavePage();
            railPane.select(id);
            if (id === "apps") open(WEB_APPS_TITLE, WEB_APPS_PATH);
            if (id === "settings") { if (settingsTakeover) setSettingsOpen(false); else openSettings(); }
            else if (settingsTakeover) setSettingsOpen(false);
            if (id === "files") projectNavigation.openFiles();
          }} />}
        railPage={railPage ? { id: railPage, sidebar: railSidebar,
          content: railPage === "rabbits" && !activeRabbit ? <LibraryRabbitWelcome /> : undefined,
          details: railPage === "rabbits" && activeRabbit ? <LibraryRabbitDetails selection={activeRabbit} computer={computerLabel}
            computerName={id => computers.find(entry => entry.id === id)?.label} /> : undefined,
          onSearch: railPage === "rabbits" ? focusLibraryRabbitSearch : undefined,
        } : undefined}
        sidebarExtra={!railPage && railPane.pane ? <RailPaneHost pane={railPane.pane} />
          : inlineCreate && (!inlineCreate.spaceMode || (spacesReady && inlineCreate.spaceAuthority === spaceAuthorityKey)) ? (
            <SidebarInlineCreate place={inlineCreate.place} initialMode={inlineCreate.initialMode}
              modes={inlineCreate.spaceMode ? [inlineCreate.spaceMode] : inlineModes}
              computerLabel={computers.find(item => item.id === inlineCreate.place.computerId)?.label ?? "This computer"}
              onClose={result => { setInlineCreate(null); if (result) refreshTerminals(); }} />
          ) : undefined}
        main={(
          <>
            <ShellBannerOutlet key={growthScope} isFlagOn={shellFlagLookup} />
            {settingsTakeover ? <div ref={setSettingsMainSlot} className="st-page-overlay st-settings-main" /> : null}
            <div className="st-page-covered" inert={settingsTakeover} aria-hidden={settingsTakeover ? true : undefined}>
            {folderBrowserOpen && !projectSession ? <StudioFolderBrowserDialog controller={folderBrowser.controller} host={folderBrowser.host} embedded /> : null}
            <StudioPageBackContext.Provider value={backFromPage}>
            <WebAppsActionsContext.Provider value={appsActions}>
            <StudioPaneChromeContext.Provider value={paneChrome}>
            <MasterChatsChromeProvider value={masterChrome}>
            <StudioInboxContext.Provider value={inboxHost}>
            <StudioFolderPageContext.Provider value={folderHost}>
            <StudioScopePageContext.Provider value={scopeHost}>
            <WebBrainComputerContext.Provider value={webBrainComputerSelection(selectedComputer, COMPUTER_ID, documentComputerId)}>
            <WebStudioSharedProvider close={close} renderInvitation={teamSharing.renderInvitation} offlinePresentation={teamSharing.offlinePresentation}>
            <div className="st-tab-panels">
              {windows.length === 0 ? (
                <StudioHome place={computerLabel} onNewChat={newChat} onNewTerminal={startHere} keys={{ terminal: "Alt+Shift+T", chat: "Alt+Shift+N" }} checklist={{ facts: checklistFacts, actions: {
                  "terminal-opened": { label: "Open terminal", onClick: newTerminal },
                  "agent-started": { label: "Manage", onClick: openMatrixModelSettings },
                } }} />
              ) : windows.filter(win => libraryBuiltinRail(win.path) !== "rabbits").map((win) => (
                <div key={win.id} className="st-tab-panel" role="tabpanel" aria-labelledby={`st-tab-${win.id}`} hidden={win.id !== activeId}>
                  <WebTabSurface win={win} chat={chat}
                    active={win.id === activeId && !(settingsTakeover && (win.path === STUDIO_SPACE_PAGE_PATH || webOwnerSpaceWindowRef(win.path, COMPUTER_ID)))}
                    warm={warmTerminals.has(win.id)} computerLabel={computerLabel} projectComputers={folderBrowser.host.computers} />
                </div>
              ))}
            </div>
            </WebStudioSharedProvider>
            </WebBrainComputerContext.Provider>
            </StudioScopePageContext.Provider>
            </StudioFolderPageContext.Provider>
            </StudioInboxContext.Provider>
            </MasterChatsChromeProvider>
            </StudioPaneChromeContext.Provider>
            </WebAppsActionsContext.Provider>
            </StudioPageBackContext.Provider>
            </div>
          </>
        )}
        rightPanel={layout.rightPanel.open && panelContext ? (
          <RightPanelHost
            context={panelContext}
            tabId={layout.rightPanel.tab}
            width={layout.rightPanel.width}
            isFlagOn={shellFlagLookup}
            onTabChange={(tab) => setLayout({ rightPanel: { ...layout.rightPanel, tab } })}
            onWidthChange={(width) => setLayout({ rightPanel: { ...layout.rightPanel, width } })}
            onClose={() => setLayout({ rightPanel: { ...layout.rightPanel, open: false } })}
          />
        ) : undefined}
        footer={<FleetStatus health={health} branch={activeBranch} />}
      />

      <Settings
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        defaultSection={settingsDefaultSection}
        sectionExplicit={settingsSectionExplicit}
        navigationRequestId={settingsNavigationRequestId}
        navigationOptions={settingsOptions}
        consumeNavigationOptions={consumeSettingsOptions}
        studioSlots={settingsTakeover ? studioSlots : undefined}
        onOpenAgentTerminal={(action) => { setSettingsOpen(false); integration.openSetupTerminal(action); }}
        onOpenProviderTerminalSession={(sessionId, target?: { gateway: string }) => { setSettingsOpen(false); integration.openExistingProviderTerminal(sessionId, target); }}
        onOpenGithubDisconnectTerminal={(sessionId) => { setSettingsOpen(false); integration.openExistingProviderTerminal(sessionId); }}
        onOpenImportedChat={(chatId) => { chat?.switchConversation(chatId); setSettingsOpen(false); open("Chat", "__chat__"); }}
      />
      {/* The persistent Matrix agent host: Desktop.tsx (and its host) is unmounted while Studio shows (D47). */}
      <WebFileAuthorityRef target={fileAuthorityRef} />
      <OnboardingWidgetHost chatOnly accountId={startup.cacheScope?.userId ?? null} onOpenChat={openOnboardingChat} onOpenSettings={openSettings} />
      <ShellMatrixAgentHost onboardingContent={<OnboardingChatSlot />} view="studio" showMinimizedRabbit={false} chat={chat} openChat={openMatrixChat} openModelSettings={openMatrixModelSettings} />
      {/* Section 89: one Icon and color picker for the sidebar, Settings › Computers and the computer page. */}
      <ComputerIdentityEditor />
      {sheetOpen ? <ShortcutSheet open onClose={() => setSheetOpen(false)} isFlagOn={shellFlagLookup}
        onOpenSettings={()=>{setSheetOpen(false);openSettings("shortcuts");}} omitShortcuts={BROWSER_RESERVED_SHORTCUTS} hostShortcuts={agentsOn || masterChatOn ? [approvalShortcutHint()] : undefined} /> : null}
      {chatDeleteDialog}
    </div>
    {/* Desktop.tsx registers the shared notification host; Studio replaces Desktop, so it registers its own. */}
    </WebProjectAgentContextNavigation.Provider>
  );
}
