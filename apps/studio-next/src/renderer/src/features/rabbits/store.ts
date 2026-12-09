import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { useEffect } from "react";
import { create } from "zustand";
import { fixtureActive } from "@/platform/launch";
import { rabbitsApi } from "./api";
import { FIGMA_RABBITS } from "./fixtures";

const REFRESH_MS = 30_000;

interface RabbitsState {
  rabbits: RabbitSummary[];
  status: "loading" | "ready" | "error";
  refresh(): Promise<void>;
}

let inflight: Promise<void> | null = null;

/** The computer's rabbits, shared by the sidebar, gallery and profile; refreshed on mount, focus and every 30 s. */
export const useRabbits = create<RabbitsState>((set) => ({
  rabbits: fixtureActive("figma") ? FIGMA_RABBITS : [],
  status: fixtureActive("figma") ? "ready" : "loading",
  refresh() {
    if (fixtureActive("figma")) return Promise.resolve();
    inflight ??= rabbitsApi.list().then(
      (rabbits) => set({ rabbits, status: "ready" }),
      (error: unknown) => {
        console.warn("[rabbits] list failed", error instanceof Error ? error.message : "unknown");
        set((state) => ({ status: state.rabbits.length ? "ready" : "error" }));
      },
    ).finally(() => { inflight = null; });
    return inflight;
  },
}));

let subscribers = 0;
let timer: ReturnType<typeof setInterval> | null = null;
const onFocus = () => { void useRabbits.getState().refresh(); };

/** Keeps the list fresh while any Rabbits view is mounted (one timer for all of them). */
export function useRabbitsLive(): RabbitsState {
  useEffect(() => {
    subscribers += 1;
    void useRabbits.getState().refresh();
    if (subscribers === 1) {
      timer = setInterval(onFocus, REFRESH_MS);
      window.addEventListener("focus", onFocus);
    }
    return () => {
      subscribers -= 1;
      if (subscribers === 0) {
        if (timer) clearInterval(timer);
        timer = null;
        window.removeEventListener("focus", onFocus);
      }
    };
  }, []);
  return useRabbits();
}
