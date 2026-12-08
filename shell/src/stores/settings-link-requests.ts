import { create } from "zustand";
import type { SettingsConnectLink, SettingsConnectService } from "@matrix-os/contracts";

/**
 * D29: Settings links apps asked for (Connect Apps with one service), handed
 * from the app-bridge launch router to the shell that owns Settings (Web
 * Desktop and Web Canvas). `connect` stays readable for the Connect Apps
 * section (WS-15) to preselect the service.
 */
interface SettingsLinkRequestsState {
  request: (SettingsConnectLink & { id: number }) | null;
  /** The last service an app asked to connect; the Connect Apps section reads and clears it. */
  connect: SettingsConnectService | null;
  open: (link: SettingsConnectLink) => void;
  consume: (id: number) => void;
  clearConnect: () => void;
}

export const useSettingsLinkRequests = create<SettingsLinkRequestsState>()((set, get) => ({
  request: null,
  connect: null,
  open: (link) => set({ request: { ...link, id: (get().request?.id ?? 0) + 1 }, connect: link.connect }),
  consume: (id) => set((state) => (state.request?.id === id ? { request: null } : state)),
  clearConnect: () => set({ connect: null }),
}));
