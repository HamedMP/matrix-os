// Transient overlay state (dialogs, palette). Navigation lives in the tabs
// store; this only tracks ephemeral open/closed flags.
import { create } from "zustand";
import type { SettingsConnectService } from "@matrix-os/contracts";
import type { StudioSettingsOptions } from "@matrix-os/ui/studio";

function normalizeRequestedSettingsSection(section: string): string {
  if (section === "agent" || section === "providers") return "agents-providers";
  // D29 names Connect Apps "integrations" (the Web section id); Electron's section is "services".
  if (section === "integrations") return "services";
  return section;
}

export type PendingProjectChatMove = {chatId: string; baseRevision: number; authorityKey: string};

interface UiState {
  createProjectOpen: boolean;
  pendingProjectChatMove: PendingProjectChatMove | null;
  projectChatMoveError: string | null;
  projectChatMoveRefreshRequest: number;
  requestProjectChatMoveRefresh: () => void;
  openCreateProjectForChat: (request: PendingProjectChatMove) => void;
  clearPendingProjectChatMove: (error?: string) => void;
  composerOpen: boolean;
  paletteOpen: boolean;
  quickOpenOpen: boolean;
  appLauncherOpen: boolean;
  // Native WebContentsViews always paint above the renderer. Any renderer
  // surface that crosses into an embed must hold one overlay lease so the
  // active embed can detach until that surface closes.
  rendererOverlayCount: number;
  // The PostHog support panel and the onboarding widget share a screen
  // corner, so each steps aside when the other opens.
  supportPanelOpen: boolean;
  homeRefreshRequest: number;
  desktopBackgroundRefreshRequest: number;
  // One-shot request for which Settings section the next Settings render
  // should select (consumed and cleared by SettingsView).
  requestedSettingsSection: string | null;
  requestedSettingsOptions?: StudioSettingsOptions;
  /** D29: the Connect Apps service an app asked to preselect; WS-15's section reads and clears it. */
  requestedSettingsConnect: SettingsConnectService | null;
  setCreateProjectOpen: (open: boolean) => void;
  openCreateProject: () => void;
  setComposerOpen: (open: boolean) => void;
  setPaletteOpen: (open: boolean) => void;
  setQuickOpenOpen: (open: boolean) => void;
  setAppLauncherOpen: (open: boolean) => void;
  acquireRendererOverlay: () => void;
  releaseRendererOverlay: () => void;
  setSupportPanelOpen: (open: boolean) => void;
  requestHomeRefresh: () => void;
  requestDesktopBackgroundRefresh: () => void;
  requestSettingsSection: (section: string, options?: StudioSettingsOptions) => void;
  clearRequestedSettingsSection: () => void;
  consumeSettingsOptions: (options: StudioSettingsOptions) => void;
  requestSettingsConnect: (service: SettingsConnectService) => void;
  clearRequestedSettingsConnect: () => void;
}

export const useUi = create<UiState>()((set) => ({
  createProjectOpen: false,
  pendingProjectChatMove: null,
  projectChatMoveError: null,
  projectChatMoveRefreshRequest: 0,
  requestProjectChatMoveRefresh: () => set(state => ({projectChatMoveRefreshRequest:(state.projectChatMoveRefreshRequest + 1) % 1_000_000})),
  openCreateProjectForChat: (request) => set({createProjectOpen:true,pendingProjectChatMove:request,projectChatMoveError:null}),
  clearPendingProjectChatMove: (error) => set({pendingProjectChatMove:null,projectChatMoveError:error ?? null}),
  composerOpen: false,
  paletteOpen: false,
  quickOpenOpen: false,
  appLauncherOpen: false,
  rendererOverlayCount: 0,
  supportPanelOpen: false,
  homeRefreshRequest: 0,
  desktopBackgroundRefreshRequest: 0,
  requestedSettingsSection: null,
  requestedSettingsConnect: null,
  setCreateProjectOpen: (open) => set({ createProjectOpen: open, ...(open ? {} : {pendingProjectChatMove:null}) }),
  openCreateProject: () => set({ createProjectOpen: true, pendingProjectChatMove:null, projectChatMoveError:null }),
  setComposerOpen: (open) => set({ composerOpen: open }),
  setPaletteOpen: (open) => set({ paletteOpen: open }),
  setQuickOpenOpen: (open) => set({ quickOpenOpen: open }),
  setAppLauncherOpen: (open) => set({ appLauncherOpen: open }),
  acquireRendererOverlay: () => set((state) => ({
    rendererOverlayCount: state.rendererOverlayCount + 1,
  })),
  releaseRendererOverlay: () => set((state) => ({
    rendererOverlayCount: Math.max(0, state.rendererOverlayCount - 1),
  })),
  setSupportPanelOpen: (open) => set({ supportPanelOpen: open }),
  requestHomeRefresh: () => set((state) => ({
    homeRefreshRequest: (state.homeRefreshRequest + 1) % 1_000_000,
  })),
  requestDesktopBackgroundRefresh: () => set((state) => ({
    desktopBackgroundRefreshRequest: (state.desktopBackgroundRefreshRequest + 1) % 1_000_000,
  })),
  requestSettingsSection: (section, options) => set({
    requestedSettingsSection: normalizeRequestedSettingsSection(section),
    requestedSettingsOptions: options,
  }),
  clearRequestedSettingsSection: () => set({ requestedSettingsSection: null }),
  consumeSettingsOptions: (options) => set(state => state.requestedSettingsOptions === options
    ? { requestedSettingsOptions: undefined } : state),
  requestSettingsConnect: (service) => set({ requestedSettingsConnect: service }),
  clearRequestedSettingsConnect: () => set({ requestedSettingsConnect: null }),
}));
