import type { RabbitTemplateSummary } from "@matrix-os/contracts/rabbits";
import { useEffect } from "react";
import { create } from "zustand";
import { rabbitsApi } from "./api";

interface TemplatesState {
  templates: RabbitTemplateSummary[];
  status: "idle" | "loading" | "ready" | "error";
  load(): Promise<void>;
}

/** Server-owned rabbit templates (`GET /api/rabbits/templates`); read once per window, retried on error. */
export const useTemplates = create<TemplatesState>((set, get) => ({
  templates: [],
  status: "idle",
  async load() {
    if (get().status === "loading" || get().status === "ready") return;
    set({ status: "loading" });
    try {
      set({ templates: await rabbitsApi.templates(), status: "ready" });
    } catch (error: unknown) {
      console.warn("[rabbits] templates failed", error instanceof Error ? error.message : "unknown");
      set({ status: "error" });
    }
  },
}));

export function useTemplatesLive(): TemplatesState {
  useEffect(() => { void useTemplates.getState().load(); }, []);
  return useTemplates();
}

export function useTemplateCount(): number {
  useEffect(() => { void useTemplates.getState().load(); }, []);
  return useTemplates((state) => state.templates.length);
}
