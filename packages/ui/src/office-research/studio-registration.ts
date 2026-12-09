import { createElement, lazy, Suspense, type ComponentType } from "react";
import { LayoutGrid, Search } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { useRegistryFlagLookup, type RegistryFlagLookup } from "../studio/registry/flag-lookup.js";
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
   * The host's PostHog-backed flag lookup. The registry itself checks only an entry's own flag and
   * `studio_v2`, so Research checks its whole chain (`studio_v2_research → studio_v2_office → studio_v2`)
   * here: the tab body renders only, and ⌘K "Research…" is registered only, while every flag is on.
   * Omitted (tests, previews), every flag counts as on.
   */
  flagLookup?: Pick<RegistryFlagLookup, "isFlagOn" | "subscribe" | "version">;
}

function chainOn(isFlagOn: (flag: string) => boolean): boolean {
  return RESEARCH_FLAG_CHAIN.every((flag) => isFlagOn(flag));
}

function newInstance(): string {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `research-${id}`;
}

/** The Research tab body for one host, gated on Research's whole flag chain. */
function createResearchSurface(host: StudioHost, options: ResearchStudioOptions): ComponentType<TabSurfaceProps> {
  const { client, presentation, renameTab, flagLookup } = options;
  const lookup = flagLookup ?? { isFlagOn: () => true, subscribe: () => () => undefined, version: () => 0 };
  return function ResearchTabSurface({ tabId }: TabSurfaceProps) {
    const isFlagOn = useRegistryFlagLookup(lookup as RegistryFlagLookup);
    if (!chainOn(isFlagOn)) {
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

/**
 * Mounts Research (Figma 38.7) into Studio: the `__research__` tab surface and the ⌘K "Research…"
 * command that opens a new Research tab. Every entry carries `studio_v2_research`; the command also
 * follows the whole flag chain. Nothing registers while research is unavailable (no WS-7).
 * Idempotent; returns one unregister.
 */
export function registerResearchStudio(host: StudioHost, options: ResearchStudioOptions): () => void {
  if (!options.available) return () => undefined;
  const { flagLookup } = options;
  const open = () => host.openTab(
    { kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: RESEARCH_BUILTIN_PATH, instance: newInstance() },
    { title: "Research", focus: true },
  );
  const removeSurface = tabSurfaces.get(SURFACE_ID)
    ? () => undefined
    : registerTabSurface({ id: SURFACE_ID, kind: "builtin", path: RESEARCH_BUILTIN_PATH, title: "Research", icon: Search, flag: RESEARCH_FLAG, component: createResearchSurface(host, options) });

  let removeCommand: (() => void) | null = null;
  const syncCommand = () => {
    const on = !flagLookup || chainOn((flag) => flagLookup.isFlagOn(flag));
    if (on && !removeCommand && !studioCommands.get(COMMAND_ID)) {
      removeCommand = registerStudioCommand({
        id: COMMAND_ID, title: "Research…", group: "Office", icon: Search, flag: RESEARCH_FLAG,
        keywords: ["research", "ask", "files", "mail", "sources", "cite"], run: open,
      });
    } else if (!on && removeCommand) {
      removeCommand();
      removeCommand = null;
    }
  };
  syncCommand();
  const unsubscribe = flagLookup ? flagLookup.subscribe(syncCommand) : () => undefined;

  return () => {
    unsubscribe();
    removeCommand?.();
    removeCommand = null;
    removeSurface();
  };
}
