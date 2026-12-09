import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { create } from "zustand";
import type { ShellContext } from "@/platform/feature";
import { useWorkspace } from "@/platform/workspace";

/** Rabbits tab kinds. Stable ids keep one tab per rabbit and one Templates tab. */
export const KIND = { profile: "rabbits.profile", templates: "rabbits.templates" } as const;
export const TEMPLATES_TAB = KIND.templates;

export const profileTabId = (rabbitId: string) => `${KIND.profile}:${rabbitId}`;

export function openProfile(ctx: ShellContext, rabbit: Pick<RabbitSummary, "rabbitId" | "name">): void {
  ctx.openTab({ id: profileTabId(rabbit.rabbitId), kind: KIND.profile, title: rabbit.name, computer: ctx.computers[0]?.slot ?? null, params: { rabbitId: rabbit.rabbitId } });
}

export function openTemplates(ctx: ShellContext): void {
  ctx.openTab({ id: TEMPLATES_TAB, kind: KIND.templates, title: "Rabbit templates", computer: null, params: {} });
}

/** Back to the gallery: the home shows while no tab is active. */
export function showGallery(ctx: ShellContext): void {
  ctx.setRail("rabbits");
  useWorkspace.setState({ activeTabId: null });
}

interface HatchState { open: boolean; templateId: string | null; set(open: boolean, templateId?: string | null): void }

/** The New rabbit dialog (R.3): one window-wide instance, opened from the sidebar, gallery, Team or ⌘K. */
export const useHatch = create<HatchState>((set) => ({
  open: false,
  templateId: null,
  set: (open, templateId = null) => set({ open, templateId }),
}));

export function startHatch(ctx: ShellContext, templateId: string | null = null): void {
  ctx.setRail("rabbits");
  useHatch.getState().set(true, templateId);
}
