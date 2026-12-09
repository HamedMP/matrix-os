import type { MatrixClient } from "@matrix-os/client";
import { useCallback, useEffect } from "react";
import { useClient } from "@/platform/client";
import type { CommandDefinition, ShellContext } from "@/platform/feature";
import { IS_MAC, matchesKeys } from "@/platform/keys";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { resolvedTheme, useAppearance } from "@/platform/theme";
import { useWorkspace } from "@/platform/workspace";
import { askConfirm } from "./confirm";

/** Closes a tab, asking first when its surface wants a confirm (⌘W on a live terminal). */
export async function closeTabWithConfirm(tabId: string): Promise<void> {
  const tab = useWorkspace.getState().tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return;
  const question = registry.surfaces.get(tab.kind)?.confirmClose?.(tab) ?? null;
  if (question && !(await askConfirm(question))) return;
  useWorkspace.getState().closeTab(tabId);
}

/** Commands the shell itself owns. Features add theirs through their registration. */
export const SHELL_COMMANDS: readonly (CommandDefinition & { featureId: string })[] = [
  { featureId: "shell", id: "palette.open", title: "Command palette", keys: "mod+k", group: "General", hidden: true, run: (ctx) => ctx.openPalette() },
  {
    featureId: "shell", id: "tab.close", title: "Close tab", keys: "mod+w", group: "Tabs",
    enabled: (ctx) => ctx.activeTab !== null,
    run: (ctx) => { if (ctx.activeTab) void closeTabWithConfirm(ctx.activeTab.id); },
  },
  { featureId: "shell", id: "tab.next", title: "Next tab", keys: "ctrl+tab", group: "Tabs", run: () => useWorkspace.getState().moveActive(1) },
  { featureId: "shell", id: "tab.previous", title: "Previous tab", keys: "ctrl+shift+tab", group: "Tabs", run: () => useWorkspace.getState().moveActive(-1) },
  { featureId: "shell", id: "sidebar.toggle", title: "Toggle sidebar", keys: "mod+b", group: "View", run: () => useWorkspace.getState().toggleSidebar() },
  { featureId: "shell", id: "panel.toggle", title: "Toggle right panel", keys: "mod+alt+b", group: "View", run: (ctx) => ctx.toggleRightPanel() },
  {
    featureId: "shell", id: "theme.toggle", title: "Switch light / dark", group: "View",
    run: (ctx) => {
      const state = useAppearance.getState();
      void state.setPreference(ctx.client, resolvedTheme(state) === "dark" ? "light" : "dark");
    },
  },
  { featureId: "shell", id: "theme.system", title: "Follow system appearance", group: "View", run: (ctx) => void useAppearance.getState().setPreference(ctx.client, "system") },
];

export function allCommands(): readonly (CommandDefinition & { featureId: string })[] {
  const ids = new Set(SHELL_COMMANDS.map((command) => command.id));
  return [...SHELL_COMMANDS, ...registry.commands.filter((command) => !ids.has(command.id))];
}

export function runCommand(command: CommandDefinition, ctx: ShellContext): void {
  if (command.enabled && !command.enabled(ctx)) return;
  try {
    const result = command.run(ctx);
    if (result instanceof Promise) {
      result.catch((error: unknown) => {
        console.error(`[studio] command ${command.id} failed`, error);
        ctx.notify({ tone: "error", title: `${command.title} didn't work`, body: "Try again in a moment." });
      });
    }
  } catch (error: unknown) {
    console.error(`[studio] command ${command.id} failed`, error);
    ctx.notify({ tone: "error", title: `${command.title} didn't work`, body: "Try again in a moment." });
  }
}

/** Runs a command by id; says so calmly when no feature owns it yet (every button stays clickable). */
export function useRunCommand(): (id: string) => void {
  const client = useClient();
  return useCallback((id: string) => {
    const ctx = shellContext(client);
    const command = allCommands().find((candidate) => candidate.id === id);
    if (command) runCommand(command, ctx);
    else ctx.notify({ id: `missing-${id}`, tone: "info", title: "Not built yet", body: `Nothing handles "${id}" yet.` });
  }, [client]);
}

/** Global key bindings for every command with `keys`. Mount once. */
export function useCommandKeys(client: MatrixClient): void {
  useEffect(() => {
    const commands = allCommands().filter((command) => command.keys);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      // While a modal (palette, confirm) is open, only it handles keys.
      if (document.querySelector("[aria-modal=true]") && !(event.key.toLowerCase() === "k" && (IS_MAC ? event.metaKey : event.ctrlKey))) return;
      const command = commands.find((candidate) => matchesKeys(event, candidate.keys!, IS_MAC));
      if (!command) return;
      event.preventDefault();
      runCommand(command, shellContext(client));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [client]);
}
