import type { MatrixClient } from "@matrix-os/client";
import { ArrowLeft, Bell, Command, Keyboard, Monitor, Moon, PanelLeft, PanelRight, RefreshCw, RotateCcw, X } from "lucide-react";
import { useCallback, useEffect } from "react";
import { useClient } from "@/platform/client";
import type { CommandDefinition, ShellContext } from "@/platform/feature";
import { IS_MAC, matchesKeys } from "@/platform/keys";
import { registry } from "@/platform/registry";
import { useSessionRowsStore } from "@/platform/session-rows";
import { shellContext } from "@/platform/shell-context";
import { resolvedTheme, useAppearance } from "@/platform/theme";
import { useComputersStore } from "@/platform/use-computers";
import { goBack, useWorkspace } from "@/platform/workspace";
import { askConfirm } from "./confirm";

/** Closes a tab, asking first when its surface wants a confirm (⌘W on a live terminal). */
export async function closeTabWithConfirm(tabId: string): Promise<void> {
  const tab = useWorkspace.getState().tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return;
  const question = registry.surfaces.get(tab.kind)?.confirmClose?.(tab) ?? null;
  if (question && !(await askConfirm(question))) return;
  useWorkspace.getState().closeTab(tabId);
}

/** Window event features listen to for "reconnect everything" (⌘⇧R): sockets, streams, attaches. */
export const RECONNECT_EVENT = "studio:reconnect";

/** Opens the first session that needs you (⌘⇧A), cycling past the active one. */
export function openNextNeedsYou(ctx: ShellContext): boolean {
  const rows = useSessionRowsStore.getState().rows.filter((row) => row.status === "needs-you");
  if (rows.length === 0) {
    ctx.notify({ id: "attention-none", tone: "info", title: "Nothing needs you" });
    return false;
  }
  const at = rows.findIndex((row) => row.selected);
  rows[(at + 1) % rows.length]!.open(ctx);
  return true;
}

/** Commands the shell itself owns. A feature command with the same id or keys wins (it knows more). */
export const SHELL_COMMANDS: readonly (CommandDefinition & { featureId: string })[] = [
  { featureId: "shell", id: "palette.open", title: "Command palette", keys: "mod+k", group: "General", hidden: true, icon: Command, run: (ctx) => ctx.openPalette() },
  {
    featureId: "shell", id: "shortcuts.open", title: "Keyboard shortcuts", sheetTitle: "Shortcut sheet", keys: "shift+?", sheetKeys: "?", group: "General", icon: Keyboard,
    run: () => useWorkspace.getState().setShortcutsOpen(true),
  },
  { featureId: "shell", id: "shortcuts.open-alt", title: "Keyboard shortcuts", keys: "mod+/", group: "General", hidden: true, run: () => useWorkspace.getState().setShortcutsOpen(true) },
  {
    featureId: "shell", id: "tab.close", title: "Close tab", keys: "mod+w", group: "Tabs", icon: X,
    enabled: (ctx) => ctx.activeTab !== null,
    run: (ctx) => { if (ctx.activeTab) void closeTabWithConfirm(ctx.activeTab.id); },
  },
  { featureId: "shell", id: "tab.next", title: "Next tab", keys: "ctrl+tab", group: "Tabs", run: () => useWorkspace.getState().moveActive(1) },
  { featureId: "shell", id: "tab.previous", title: "Previous tab", keys: "ctrl+shift+tab", group: "Tabs", hidden: true, run: () => useWorkspace.getState().moveActive(-1) },
  {
    featureId: "shell", id: "tab.reopen", title: "Reopen closed tab", keys: "mod+shift+t", group: "Tabs", icon: RotateCcw,
    enabled: () => useWorkspace.getState().closed.length > 0,
    run: (ctx) => {
      const reopened = useWorkspace.getState().reopenClosed((tab) => registry.surfaces.get(tab.kind)?.canReopen?.(tab) ?? registry.surfaces.has(tab.kind));
      if (!reopened) ctx.notify({ id: "reopen-none", tone: "info", title: "No closed tabs to reopen" });
    },
  },
  {
    featureId: "shell", id: "navigate.back", title: "Back", group: "General", icon: ArrowLeft,
    run: (ctx) => { if (!goBack()) ctx.notify({ id: "back-none", tone: "info", title: "Nowhere to go back to" }); },
  },
  { featureId: "shell", id: "sidebar.toggle", title: "Toggle sidebar", keys: "mod+b", group: "General", icon: PanelLeft, run: () => useWorkspace.getState().toggleSidebar() },
  { featureId: "shell", id: "panel.toggle", title: "Toggle right panel", keys: "mod+j", group: "General", icon: PanelRight, run: (ctx) => ctx.toggleRightPanel() },
  { featureId: "shell", id: "panel.toggle-alt", title: "Toggle right panel", keys: "mod+alt+b", group: "General", hidden: true, run: (ctx) => ctx.toggleRightPanel() },
  {
    featureId: "shell", id: "attention.next", title: "Next item that needs you", keys: "mod+shift+a", group: "Attention", icon: Bell,
    run: (ctx) => { openNextNeedsYou(ctx); },
  },
  {
    featureId: "shell", id: "computers.switch", title: "Switch computer", keys: "mod+shift+c", group: "Computers", icon: Monitor,
    context: (ctx) => {
      const slot = ctx.activeTab?.computer;
      return (slot && ctx.computers.find((computer) => computer.slot === slot)?.label) || null;
    },
    run: () => useWorkspace.getState().setPaletteOpen(true, "computers"),
  },
  {
    featureId: "shell", id: "computers.reconnect", title: "Reconnect", keys: "mod+shift+r", group: "Computers", icon: RefreshCw,
    run: async (ctx) => {
      window.dispatchEvent(new Event(RECONNECT_EVENT));
      await useComputersStore.getState().refresh(ctx.client);
      const offline = useComputersStore.getState().computers.filter((computer) => computer.health === "offline").length;
      ctx.notify({ id: "reconnect", tone: offline ? "warning" : "success", title: offline ? `${offline} offline` : "Reconnected" });
    },
  },
  {
    featureId: "shell", id: "theme.toggle", title: "Switch light / dark", group: "View", icon: Moon,
    run: (ctx) => {
      const state = useAppearance.getState();
      void state.setPreference(ctx.client, resolvedTheme(state) === "dark" ? "light" : "dark");
    },
  },
  { featureId: "shell", id: "theme.system", title: "Follow system appearance", group: "View", icon: Monitor, run: (ctx) => void useAppearance.getState().setPreference(ctx.client, "system") },
];

/** Every command: features first, then the shell's for ids and keys no feature took. */
export function allCommands(): readonly (CommandDefinition & { featureId: string })[] {
  const ids = new Set(registry.commands.map((command) => command.id));
  const keys = new Set(registry.commands.flatMap((command) => (command.keys ? [command.keys.toLowerCase()] : [])));
  return [
    ...registry.commands,
    ...SHELL_COMMANDS.filter((command) => !ids.has(command.id) && !(command.keys && keys.has(command.keys.toLowerCase()))),
  ];
}

/** True when some feature (or the shell) handles the id. The registry is fixed at build time. */
export const hasCommand = (id: string): boolean => allCommands().some((command) => command.id === id);

export function runCommand(command: CommandDefinition, ctx: ShellContext, input?: { query: string }): void {
  if (command.enabled && !command.enabled(ctx)) return;
  const fail = (error: unknown) => {
    console.error(`[studio] command ${command.id} failed`, error);
    ctx.notify({ tone: "error", title: `${command.title} didn't work`, body: "Try again in a moment." });
  };
  try {
    const result = input ? command.run(ctx, input) : command.run(ctx);
    if (result instanceof Promise) result.catch(fail);
  } catch (error: unknown) {
    fail(error);
  }
}

/**
 * Runs a command by id. Every id a control names is registered (src/main/command-ids.test.ts checks the
 * sources); gate optional ones with `hasCommand`. An unknown id is a bug: it is logged and the
 * person is told plainly that nothing happened.
 */
export function useRunCommand(): (id: string) => void {
  const client = useClient();
  return useCallback((id: string) => {
    const ctx = shellContext(client);
    const command = allCommands().find((candidate) => candidate.id === id);
    if (command) { runCommand(command, ctx); return; }
    console.error(`[studio] no command "${id}"`);
    ctx.notify({ id: `missing-${id}`, tone: "warning", title: "That didn’t work", body: "This control isn’t connected to anything." });
  }, [client]);
}

/** True when the key goes to text: an input, a text area, an editable node or a terminal. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(".xterm")) return true;
  if (target instanceof HTMLInputElement) return !["button", "checkbox", "radio", "range", "submit", "reset", "color"].includes(target.type);
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target instanceof HTMLElement && target.isContentEditable);
}

/**
 * Plain or shift-only keys ("?") are text while typing; chords with ⌘/Ctrl/Alt are not, and
 * neither are function keys (F2 renames the focused terminal; it never types anything).
 */
export const isChord = (keys: string): boolean => /(^|\+)(mod|ctrl|alt)\+/.test(keys.toLowerCase()) || /(^|\+)f\d{1,2}$/.test(keys.toLowerCase());

/** Global key bindings for every command with `keys`. Mount once. */
export function useCommandKeys(client: MatrixClient): void {
  useEffect(() => {
    const commands = allCommands().filter((command) => command.keys);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      // While a modal (palette, confirm) is open, only it handles keys.
      if (document.querySelector("[aria-modal=true]") && !(event.key.toLowerCase() === "k" && (IS_MAC ? event.metaKey : event.ctrlKey))) return;
      const typing = isTypingTarget(event.target);
      const command = commands.find((candidate) => (!typing || isChord(candidate.keys!)) && matchesKeys(event, candidate.keys!, IS_MAC));
      if (!command) return;
      const ctx = shellContext(client);
      // A disabled command leaves the key to whatever else wants it (e.g. ⌘W with no tab).
      if (command.enabled && !command.enabled(ctx)) return;
      event.preventDefault();
      runCommand(command, ctx);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [client]);
}
