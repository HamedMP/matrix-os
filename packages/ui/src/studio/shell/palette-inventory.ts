import { createElement } from "react";
import { STUDIO_KIND_ICONS } from "../icon-map.js";
import { HerdrAgentMark } from "../../terminal/HerdrAgentMark.js";
import { Columns2, Monitor, Settings } from "lucide-react";
import type { SidebarComputerSource, SidebarSources, SidebarTerminalSource } from "../model/sidebar-model.js";
import type { StudioPaletteItem } from "./StudioPalette.js";
import { sidebarV1TerminalSpace } from "../model/sidebar-v1-tabs.js";

const RECENT_LIMIT = 3;

interface PaletteNavigation {
  canOpenTerminal(computerId: string): boolean;
  openTerminal(computerId: string, terminal: SidebarTerminalSource, split: boolean): void;
  openChat(chatId: string, title: string): void;
  chatProject?(chatId: string): string | null | undefined;
}

function itemContext(computer: SidebarComputerSource | undefined, projectId: string | null | undefined): string | undefined {
  const project = computer?.projects.find(({ id }) => id === projectId)?.name;
  return [project, computer?.label].filter(Boolean).join(" · ") || undefined;
}

/** "~/projects/x" for a home-relative folder; absolute and "~" paths as they are. */
function folderLabel(folder: string | null | undefined): string | undefined {
  if (!folder) return undefined;
  return folder.startsWith("/") || folder.startsWith("~") ? folder : `~/${folder}`;
}

/** Hamed 2026-12-13: where a running agent is: its space, its folder (else project), its computer. */
function terminalContext(sources: SidebarSources, computer: SidebarComputerSource, terminal: SidebarTerminalSource): string | undefined {
  const ownerSpace = (terminal.spaceIds ?? (terminal.spaceId ? [terminal.spaceId] : []))
    .map((id) => sources.ownerSpaces?.spaces.find((space) => space.id === id)?.name).find(Boolean);
  const space = ownerSpace ?? sidebarV1TerminalSpace(computer.id, terminal)?.label;
  const folder = folderLabel(terminal.currentFolder ?? terminal.cwd);
  const project = computer.projects.find(({ id }) => id === terminal.projectId)?.name;
  return [space, folder ?? project, computer.label].filter(Boolean).join(" · ") || undefined;
}

/** Use the sidebar's inventory, including sessions whose tab is closed or whose group is collapsed. */
export function studioPaletteInventory(sources: SidebarSources, defaultComputerId: string, navigation: PaletteNavigation) {
  const records: Array<{ item: StudioPaletteItem; updatedAt?: string | null }> = [];
  for (const computer of sources.computers) {
    if (!navigation.canOpenTerminal(computer.id)) continue;
    for (const terminal of computer.terminals) {
      if (terminal.lifecycle?.archivedAt) continue;
      records.push({ updatedAt: terminal.updatedAt, item: {
        id: `terminal:${computer.id}:${terminal.id}`,
        label: terminal.title,
        icon: STUDIO_KIND_ICONS.terminal,
        // The agent's own logo, as the sidebar row shows it (Hamed 2026-12-13).
        ...(terminal.agent ? { mark: createElement("span", { "data-agent-mark": terminal.agent }, createElement(HerdrAgentMark, { agent: terminal.agent, size: 16, decorative: true })) } : {}),
        context: terminalContext(sources, computer, terminal),
        run: ({ split }) => navigation.openTerminal(computer.id, terminal, split),
      } });
    }
  }
  for (const chat of sources.chats ?? []) {
    if (chat.lifecycle?.archivedAt) continue;
    const computerId = chat.ref?.kind === "chat" ? chat.ref.computerId : chat.computerId ?? defaultComputerId;
    if (computerId !== defaultComputerId) continue;
    const computer = sources.computers.find(({ id }) => id === computerId);
    records.push({ updatedAt: chat.updatedAt, item: {
      id: `chat:${computerId}:${chat.id}`,
      label: chat.title,
      icon: STUDIO_KIND_ICONS.chat,
      context: itemContext(computer, chat.projectId ?? navigation.chatProject?.(chat.id)),
      run: () => navigation.openChat(chat.id, chat.title),
    } });
  }
  const searchItems = records.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")).map(({ item }) => item);
  return { recent: searchItems.slice(0, RECENT_LIMIT), searchItems };
}

type Action = Pick<StudioPaletteItem, "run" | "shortcut" | "context">;

/** Put 3b.9's host actions first while keeping the registered command's own dispatch and key label. */
export function studioPaletteActions(registered: readonly StudioPaletteItem[], actions: {
  newTerminal: Action;
  newChat: Action;
  splitRight?: Action;
  switchComputer?: Action;
  settings: Action;
}): StudioPaletteItem[] {
  const newChatId = "command:tabs.new-chat";
  const featured: StudioPaletteItem[] = [
    { id: "studio.new-terminal", label: "New terminal", icon: STUDIO_KIND_ICONS.terminal, ...actions.newTerminal },
    registered.find(({ id }) => id === newChatId) ?? { id: newChatId, label: "New chat", icon: STUDIO_KIND_ICONS.chat, ...actions.newChat },
  ];
  if (actions.splitRight) featured.push({ id: "terminal.split-right", label: "Split right", icon: Columns2, ...actions.splitRight });
  if (actions.switchComputer) featured.push({ id: "studio.switch-computer", label: "Switch computer", icon: Monitor, ...actions.switchComputer });
  featured.push({ id: "studio.open-settings", label: "Open settings", icon: Settings, ...actions.settings });
  return [...featured, ...registered.filter(({ id }) => !featured.some((action) => action.id === id))];
}
