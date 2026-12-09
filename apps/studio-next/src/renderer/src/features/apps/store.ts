import { create } from "zustand";
import { appsApi, type ComputerApp } from "./api";
import { pushRecent, readRecents, writeRecents } from "./model";

interface AppsState {
  apps: ComputerApp[];
  status: "loading" | "ready" | "error";
  recents: string[];
  refresh(): Promise<void>;
  touch(slug: string): void;
}

let inflight: Promise<void> | null = null;

/** The computer's apps (sidebar + launcher) and the owner's recently used list (this window profile). */
export const useApps = create<AppsState>((set, get) => ({
  apps: [],
  status: "loading",
  recents: readRecents(),
  refresh() {
    inflight ??= appsApi.computerApps().then(
      (apps) => set({ apps: apps.slice(0, 300), status: "ready" }),
      (error: unknown) => {
        console.warn("[apps] list failed", error instanceof Error ? error.message : "unknown");
        set((state) => ({ status: state.apps.length ? "ready" : "error" }));
      },
    ).finally(() => { inflight = null; });
    return inflight;
  },
  touch(slug) {
    const recents = pushRecent(get().recents, slug);
    set({ recents });
    writeRecents(recents);
  },
}));
