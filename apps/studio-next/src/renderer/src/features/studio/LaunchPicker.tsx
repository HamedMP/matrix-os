import { Laptop, Monitor, Server } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ComputerKind } from "@/platform/computers";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { newTerminal } from "@/features/terminals/actions";
import { useTerminals } from "@/features/terminals/store";

/**
 * Starting a session on a computer (and in a project): a terminal, the 25.1 agent menu, or a chat.
 * The sidebar's "+" menus, its right-click menus and the empty states all launch through here.
 */

export type LaunchKind = "terminal" | "agent" | "chat";

export function computerIcon(kind: ComputerKind): LucideIcon {
  return kind === "cloud" ? Monitor : kind === "this-mac" ? Laptop : Server;
}

export interface LaunchOptions { kind: LaunchKind; computer: string; project: { id: string; cwd: string } | null; split: boolean }

/** Runs the chosen launch: a terminal, the 25.1 agent menu, or a chat on that computer. */
export function launch(client: Parameters<typeof shellContext>[0], options: LaunchOptions): void {
  const ctx = shellContext(client);
  if (options.kind === "terminal") {
    void newTerminal(ctx, options.computer, { ...(options.project ? { project: options.project } : {}), split: options.split });
    return;
  }
  if (options.kind === "agent") {
    useTerminals.setState({ agentMenu: options.computer, agentProject: options.project });
    return;
  }
  const chat = registry.newTab.find((action) => action.id === "chat.new-tab");
  if (chat) chat.run(ctx, options.computer);
  else ctx.notify({ id: "launch-chat", tone: "info", title: "Chat isn't ready yet", body: "Try again in a moment." });
}
