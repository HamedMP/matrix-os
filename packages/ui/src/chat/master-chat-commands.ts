import { useEffect, useLayoutEffect, useRef } from "react";
import { Globe } from "lucide-react";
import { ChatMasterScopeSchema, type ChatMasterScope } from "@matrix-os/contracts";
import { createActions, studioCommands } from "../studio/registry/registries.js";
import { studioHost } from "../studio/registry/studio-host.js";
import type { MasterChatsChromeValue } from "./master-chat-chrome.js";

interface MasterChatCommand { id: string; title: string; scope: ChatMasterScope }

/** "Open Matrix chat" (the global master), then one per scope: Global, this computer, the current project. */
export function masterChatCommands(computer: { id: string; label: string } | undefined, project: { id: string; label: string } | null): MasterChatCommand[] {
  const commands: MasterChatCommand[] = [
    { id: "chat.master.open", title: "Open Matrix chat", scope: "global" },
    { id: "chat.master.global", title: "Matrix chat · Global", scope: "global" },
  ];
  if (computer && ChatMasterScopeSchema.safeParse(computer.id).success && computer.id.startsWith("computer:")) {
    commands.push({ id: "chat.master.computer", title: `Matrix chat · ${computer.label}`, scope: computer.id });
  }
  const projectScope = project ? `project:${project.id}` : null;
  if (project && projectScope && ChatMasterScopeSchema.safeParse(projectScope).success) {
    commands.push({ id: "chat.master.project", title: `Matrix chat · ${project.label}`, scope: projectScope });
  }
  return commands;
}

/**
 * Figma 5.1: the master chats from the palette ("Open Matrix chat" and one entry per scope) and the New… menu
 * ("Matrix chat"), never from a sidebar section, with no keyboard shortcut. A scope's listed master opens through
 * `studioHost.host.openTab({ kind: "chat", … })` (WS-3's chat-ref contract); a scope without one yet is created
 * through the host's `openScope`, which opens it once the gateway answers. Registered while `chrome` is on.
 */
export function useMasterChatCommands(chrome: MasterChatsChromeValue | null, project: { id: string; label: string } | null): void {
  const latest = useRef(chrome);
  useLayoutEffect(() => { latest.current = chrome; });
  const enabled = chrome !== null;
  const commands = enabled ? masterChatCommands(chrome.computer, project) : [];
  // Registered again only when an entry changes, never because the host re-rendered.
  const key = commands.map((command) => `${command.id}\u0000${command.title}\u0000${command.scope}`).join("\n");
  useEffect(() => {
    if (!key) return;
    const open = (scope: ChatMasterScope) => {
      const current = latest.current;
      if (!current) return;
      const row = current.rows.find((candidate) => candidate.scope === scope);
      if (row && current.computer) studioHost.host.openTab({ kind: "chat", computerId: current.computer.id, chatId: row.chatId }, { title: row.title });
      else current.openScope(scope);
    };
    const entries = key.split("\n").map((line) => {
      const [id, title, scope] = line.split("\u0000") as [string, string, ChatMasterScope];
      return { id, title, scope };
    });
    const unregister = [
      ...entries.map((entry) => studioCommands.register({
        id: entry.id, title: entry.title, group: "Chat", icon: Globe, keywords: ["matrix", "master", "chat"], run: () => open(entry.scope),
      })),
      createActions.register({ id: "chat.master.new", label: "Matrix chat", icon: Globe, group: "start", order: 20, run: () => open("global") }),
    ];
    return () => { for (const dispose of unregister) dispose(); };
  }, [key]);
}
