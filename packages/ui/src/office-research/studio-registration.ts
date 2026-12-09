import { createElement, lazy, Suspense, type ComponentType } from "react";
import { Search } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { registerStudioCommand, registerTabSurface, studioCommands, tabSurfaces, type TabSurfaceProps } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { RESEARCH_BUILTIN_PATH, RESEARCH_FLAG, type ResearchClient } from "./research-model.js";

const SURFACE_ID = `builtin:${RESEARCH_BUILTIN_PATH}`;
const COMMAND_ID = "research.new";

const LazyResearchView = lazy(async () => ({ default: (await import("./ResearchView.js")).ResearchView }));

export interface ResearchStudioOptions {
  client: ResearchClient;
  /** Renames the host tab to "Research · <topic>" once answered; omitted, the tab keeps "Research". */
  renameTab?: (tabId: string, title: string) => void;
}

function newInstance(): string {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `research-${id}`;
}

/**
 * Mounts Research (Figma 38.7) into Studio: the `__research__` tab surface and the ⌘K "Research…"
 * command that opens a new Research tab. Every entry carries `studio_v2_research`, and nothing registers
 * while the client reports research unavailable (no WS-7). Idempotent; returns one unregister.
 */
export function registerResearchStudio(host: StudioHost, options: ResearchStudioOptions): () => void {
  if (!options.client.available()) return () => undefined;
  const { client, renameTab } = options;
  const surface: ComponentType<TabSurfaceProps> = ({ tabId }) => createElement(Suspense, { fallback: null },
    createElement(LazyResearchView, {
      client,
      onTitleChange: renameTab ? (title: string) => renameTab(tabId, title) : undefined,
      onOpenSettings: () => host.openSettings("agents-providers"),
    }));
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
