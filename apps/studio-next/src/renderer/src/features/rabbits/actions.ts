import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { create } from "zustand";
import type { ShellContext } from "@/platform/feature";
import { useWorkspace } from "@/platform/workspace";

/** Rabbits tab kinds. Stable ids keep one tab per rabbit and one Templates tab. */
export const KIND = { gallery: "rabbits.gallery", profile: "rabbits.profile", templates: "rabbits.templates" } as const;
export const TEMPLATES_TAB = KIND.templates;

export const profileTabId = (rabbitId: string) => `${KIND.profile}:${rabbitId}`;

export function openProfile(ctx: ShellContext, rabbit: Pick<RabbitSummary, "rabbitId" | "name">): void {
  ctx.openTab({ id: profileTabId(rabbit.rabbitId), kind: KIND.profile, title: rabbit.name, computer: ctx.computers[0]?.slot ?? null, params: { rabbitId: rabbit.rabbitId } });
}

export function openTemplates(ctx: ShellContext): void {
  ctx.openTab({ id: TEMPLATES_TAB, kind: KIND.templates, title: "Rabbit templates", computer: null, params: {} });
}

/** The gallery as its own tab ("Rabbits", R.1), so it shows over whatever tab was in front. */
export function showGallery(ctx: ShellContext): void {
  ctx.setRail("rabbits");
  ctx.openTab({ id: KIND.gallery, kind: KIND.gallery, title: "Rabbits", computer: ctx.computers[0]?.slot ?? null, params: {} });
}

/** Picking Rabbits on the rail brings a Rabbits tab forward unless one already is. */
export function focusOnRailEnter(ctx: ShellContext): void {
  const { tabs, activeTabId } = useWorkspace.getState();
  const active = tabs.find((tab) => tab.id === activeTabId);
  if (!active?.kind.startsWith("rabbits.")) showGallery(ctx);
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
