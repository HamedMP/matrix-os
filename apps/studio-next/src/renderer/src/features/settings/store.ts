import type { ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { create } from "zustand";
import { useWorkspace } from "@/platform/workspace";
import { fetchProviderSettings } from "./data/api";
import { ALL_PAGES, groupOf, type PageId } from "./nav";

/** Settings navigation and the provider snapshot, shared by the sidebar and the page. */
interface SettingsState {
  page: PageId;
  /** Sub-page id, or null: the harness (34.11 account pool) under Agents & providers, the computer slot under Computers. */
  harness: string | null;
  openGroup: string;
  query: string;
  provider: { status: "idle" | "loading" | "ready" | "error"; snapshot: ProviderSettingsSnapshot | null; refreshing: boolean };
  open(page: PageId, harness?: string | null): void;
  toggleGroup(groupId: string): void;
  setQuery(query: string): void;
  loadProviders(options?: { refresh?: boolean; force?: boolean }): Promise<void>;
  setSnapshot(snapshot: ProviderSettingsSnapshot): void;
  /** Agents & providers per computer (93.6): the runtime slot whose harnesses the page shows and changes. */
  computer: string;
  setComputer(slot: string): void;
}

const FRESH_MS = 30_000;
let loadedAt = 0;
let inFlight: Promise<void> | null = null;
let inFlightFor = "";

/** Deep link and captures: `?settings=<page>&sub=<harness or computer slot>`. */
function initialPage(): { page: PageId; sub: string | null } {
  if (typeof location === "undefined") return { page: "agents-providers", sub: null };
  const params = new URLSearchParams(location.search);
  const page = ALL_PAGES.find((candidate) => candidate.id === params.get("settings"))?.id ?? "agents-providers";
  const sub = params.get("sub");
  return { page, sub: sub && /^[A-Za-z0-9_.:-]{1,64}$/.test(sub) ? sub : null };
}
const initial = initialPage();

export const useSettings = create<SettingsState>((set, get) => ({
  page: initial.page,
  harness: initial.sub,
  openGroup: groupOf(initial.page).id,
  query: "",
  provider: { status: "idle", snapshot: null, refreshing: false },
  open(page, harness = null) {
    set({ page, harness, openGroup: groupOf(page).id, query: "" });
  },
  toggleGroup(groupId) {
    set({ openGroup: get().openGroup === groupId ? groupOf(get().page).id : groupId });
  },
  setQuery(query) {
    set({ query: query.slice(0, 80) });
  },
  async loadProviders({ refresh = false, force = false } = {}) {
    const computer = get().computer;
    if (inFlight && inFlightFor === computer) return inFlight;
    if (!force && !refresh && get().provider.snapshot && Date.now() - loadedAt < FRESH_MS) return;
    const previous = get().provider;
    set({ provider: { ...previous, status: previous.snapshot ? previous.status : "loading", refreshing: true } });
    let request: Promise<void> | null = null;
    request = (async () => {
      try {
        const snapshot = await fetchProviderSettings(refresh, computer);
        if (get().computer !== computer) return; // the owner switched computers meanwhile
        loadedAt = Date.now();
        set({ provider: { status: "ready", snapshot, refreshing: false } });
      } catch (error: unknown) {
        if (get().computer !== computer) return;
        console.error("[settings] provider settings unavailable", error instanceof Error ? error.message : typeof error);
        set({ provider: { status: previous.snapshot ? "ready" : "error", snapshot: previous.snapshot, refreshing: false } });
      } finally {
        if (inFlight === request) inFlight = null;
      }
    })();
    inFlight = request;
    inFlightFor = computer;
    return request;
  },
  setSnapshot(snapshot) {
    loadedAt = Date.now();
    set({ provider: { status: "ready", snapshot, refreshing: false } });
  },
  computer: "primary",
  setComputer(slot) {
    if (slot === get().computer || !/^[a-z0-9-]{1,64}$/.test(slot)) return;
    loadedAt = 0;
    set({ computer: slot, provider: { status: "loading", snapshot: null, refreshing: true } });
    void get().loadProviders({ force: true });
  },
}));

/** Where "Back to app" and × return: the rail item that was active before Settings opened. */
let previousRail = "studio";
useWorkspace.subscribe((state, prev) => {
  if (state.rail === "settings" && prev.rail !== "settings") previousRail = prev.rail;
});

export function leaveSettings(): void {
  useWorkspace.getState().setRail(previousRail === "settings" ? "studio" : previousRail);
}

/** Opens Settings on a page from anywhere (commands, other features via `settings.open`). */
export function openSettings(page: PageId = useSettings.getState().page, harness: string | null = null): void {
  useSettings.getState().open(page, harness);
  useWorkspace.getState().setRail("settings");
}
