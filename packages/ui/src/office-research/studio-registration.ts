import { createElement, lazy, Suspense, type ComponentType } from "react";
import { LayoutGrid, Search } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { registerStudioCommand, registerTabSurface, studioCommands, tabSurfaces, type TabSurfaceProps } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { RESEARCH_BUILTIN_PATH, RESEARCH_FLAG, RESEARCH_FLAG_CHAIN, type ResearchClient, type ResearchPresentation } from "./research-model.js";

const SURFACE_ID = `builtin:${RESEARCH_BUILTIN_PATH}`;
const COMMAND_ID = "research.new";

const LazyResearchView = lazy(async () => ({ default: (await import("./ResearchView.js")).ResearchView }));

export interface ResearchStudioOptions {
  /** WS-7's Brain client (`ask` + `askSources`). */
  client: ResearchClient;
  /** `researchAvailable`: false registers nothing (no WS-7 on this host). */
  available: boolean;
  /** Fixture only: the seeded Figma presentation, shown with a "Sample answer" mark. */
  presentation?: ResearchPresentation;
  /** Renames the host tab to "Research · <topic>" once answered; omitted, the tab keeps "Research". */
  renameTab?: (tabId: string, title: string) => void;
  /**
   * The host's registry flag hook (`useDesktopFlagLookup`, `useShellFlagLookup`). The registry checks an
   * entry's own flag and `studio_v2`; the tab checks Research's whole chain, so `studio_v2_office` off hides it.
   */
  useFlag?: () => (flag: string) => boolean;
}

const allFlagsOn = () => () => true;

function newInstance(): string {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `research-${id}`;
}

/**
 * Mounts Research (Figma 38.7) into Studio: the `__research__` tab surface and the ⌘K "Research…"
 * command that opens a new Research tab. Every entry carries `studio_v2_research`, and nothing registers
 * while research is unavailable (no WS-7). Idempotent; returns one unregister.
 */
/** The Research tab body for one host, gated on Research's whole flag chain through the host's flag hook. */
function createResearchSurface(host: StudioHost, options: ResearchStudioOptions, useHostFlag: () => (flag: string) => boolean): ComponentType<TabSurfaceProps> {
  const { client, presentation, renameTab } = options;
  return function ResearchTabSurface({ tabId }: TabSurfaceProps) {
    const isFlagOn = useHostFlag();
    if (!RESEARCH_FLAG_CHAIN.every((flag) => isFlagOn(flag))) {
      return createElement("div", { className: "st-root", style: { display: "flex", flex: 1 } },
        createElement(EmptyState, { icon: LayoutGrid, title: "This page isn't available", description: "It may be turned off for your account, or not installed in this version." }));
    }
    return createElement(Suspense, { fallback: null }, createElement(LazyResearchView, {
      client,
      presentation,
      onTitleChange: renameTab ? (title: string) => renameTab(tabId, title) : undefined,
      onOpenSettings: () => host.openSettings("agents-providers"),
    }));
  };
}

export function registerResearchStudio(host: StudioHost, options: ResearchStudioOptions): () => void {
  if (!options.available) return () => undefined;
  const surface = createResearchSurface(host, options, options.useFlag ?? allFlagsOn);
  const open = () => host.openTab(
    { kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: RESEARCH_BUILTIN_PATH, instance: newInstance() },
    { title: "Research", focus: true },
  );
  const off = [
    ...(tabSurfaces.get(SURFACE_ID) ? [] : [registerTabSurface({ id: SURFACE_ID, kind: "builtin", path: RESEARCH_BUILTIN_PATH, title: "Research", icon: Search, flag: RESEARCH_FLAG, component: surface })]),
    ...(studioCommands.get(COMMAND_ID) ? [] : [registerStudioCommand({
      id: COMMAND_ID, title: "Research…", group: "Office", icon: Search, flag: RESEARCH_FLAG,
      keywords: ["research", "ask", "files", "mail", "sources", "cite"], run: open,
    })]),
  ];
  return () => { for (const unregister of off) unregister(); };
}
