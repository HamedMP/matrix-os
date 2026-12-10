import { useMemo } from "react";
import { FolderGit2, MessageSquare, Terminal } from "lucide-react";
import { useRegistry } from "../registry/create-registry.js";
import { createActions, visibleEntries, type CreateAction } from "../registry/registries.js";
import type { MenuEntry, MenuSection } from "./Menu.js";
import { platformShortcut } from "../model/shortcuts.js";

/** A host-owned New… item. `shortcut` only when the host really binds it (Web can't use ⌘T/⌘N). */
export interface NewMenuHostAction { run: () => void; shortcut?: string }

/**
 * The host's own New… items. New agent session is not one: WS-4 registers it (createAction group "start"), so a host
 * slot could only duplicate its row and id.
 */
export interface NewMenuHostActions {
  isFlagOn: (flag: string) => boolean;
  newChat?: NewMenuHostAction;
  newTerminal?: NewMenuHostAction;
  newProject?: NewMenuHostAction;
}

function hostEntry(id: string, label: string, icon: MenuEntry["icon"], action: NewMenuHostAction | undefined): MenuEntry[] {
  return action ? [{ id, label, icon, shortcut: action.shortcut, onSelect: action.run }] : [];
}

function registeredEntry(action: CreateAction): MenuEntry {
  // A registered action's key in this platform's form (L7.1: ⌘⇧N / Ctrl+Alt+Shift+N, ⌘⌥N / Ctrl+Alt+N).
  return { id: action.id, label: action.label, icon: action.icon, shortcut: action.shortcut ? platformShortcut(action.shortcut) : undefined, onSelect: action.run };
}

/**
 * Figma L7.1 New… menu (3184:125248): start work (chat, terminal, then registered start actions such as New agent
 * session), make things (project plus owners' create actions) and files. Only items with a real action appear; empty
 * sections are dropped.
 */
export function useNewMenuSections({ isFlagOn, newChat, newTerminal, newProject }: NewMenuHostActions): MenuSection[] {
  const registered = useRegistry(createActions);
  return useMemo(() => {
    const visible = visibleEntries(registered, isFlagOn);
    const sections: MenuSection[] = [
      { id: "start", items: [
        ...hostEntry("new-chat", "New chat", MessageSquare, newChat),
        ...hostEntry("new-terminal", "New terminal", Terminal, newTerminal),
        ...visible.filter((action) => action.group === "start").map(registeredEntry),
      ] },
      { id: "create", items: [
        ...hostEntry("new-project", "New project", FolderGit2, newProject),
        ...visible.filter((action) => (action.group ?? "create") === "create").map(registeredEntry),
      ] },
      { id: "file", items: visible.filter((action) => action.group === "file").map(registeredEntry) },
    ];
    return sections.filter((section) => section.items.length > 0);
  }, [registered, isFlagOn, newChat, newTerminal, newProject]);
}

/** The New… menu for one place (a sidebar computer's "+"): the named items run the place's own handler instead. */
export function scopeNewMenu(sections: readonly MenuSection[], scoped: Readonly<Record<string, () => void>>): MenuSection[] {
  return sections.map((section) => ({ ...section, items: section.items.map((item) => (scoped[item.id] ? { ...item, onSelect: scoped[item.id]! } : item)) }));
}
