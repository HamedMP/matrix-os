import { useMemo, type ReactNode } from "react";
import { FolderOpen, FolderPlus, GitBranch, Layers, MessageSquare, Terminal } from "lucide-react";
import { useRegistry } from "../registry/create-registry.js";
import { createActions, visibleEntries, type CreateAction } from "../registry/registries.js";
import type { MenuEntry, MenuSection } from "./Menu.js";
import { platformShortcut } from "../model/shortcuts.js";

/** A host-owned New… item. `shortcut` only when the host really binds it (Web can't use ⌘T/⌘N). */
export interface NewMenuHostAction { run: () => void; shortcut?: string }

/** New terminal: with `chooser`, the item opens Figma 25.1's chooser in place of the menu (t1jb) instead of running. */
export interface NewTerminalHostAction extends NewMenuHostAction { chooser?: () => ReactNode }

/**
 * The host's own New… items. New agent session is not one: WS-4 registers it (createAction group "start"), so a host
 * slot could only duplicate its row and id. Hamed 14:4x: projects are folders, so "New project" is gone; New folder and
 * Open folder… open the sidebar's inline create row (Figma 99.2).
 */
export interface NewMenuHostActions {
  isFlagOn: (flag: string) => boolean;
  newChat?: NewMenuHostAction;
  newTerminal?: NewTerminalHostAction;
  /** "New folder": the inline create row in folder mode. Supersedes Files' registered New folder in this menu. */
  newFolder?: NewMenuHostAction;
  newSpace?: NewMenuHostAction;
  /** "Open folder…": Choose a folder… (only when the host has a picker) and From a Git URL (the inline row's git-url mode). */
  openFolder?: { choose?: NewMenuHostAction; fromGitUrl?: NewMenuHostAction };
}

/** Files' own New folder (opens Files): the host's inline New folder replaces it in this menu. */
const FILES_NEW_FOLDER_ID = "files.new-folder";

function hostEntry(id: string, label: string, icon: MenuEntry["icon"], action: NewMenuHostAction | undefined): MenuEntry[] {
  return action ? [{ id, label, icon, shortcut: action.shortcut, onSelect: action.run }] : [];
}

function openFolderEntry(openFolder: NewMenuHostActions["openFolder"]): MenuEntry[] {
  const children = [
    ...hostEntry("open-folder-choose", "Choose a folder…", FolderOpen, openFolder?.choose),
    ...hostEntry("open-folder-git-url", "From a Git URL", GitBranch, openFolder?.fromGitUrl),
  ];
  // "Open folder… ›" promises a folder picker: with none, the clone stands alone (same id, so a "+" still scopes it).
  if (!openFolder?.choose) return openFolder?.fromGitUrl ? hostEntry("open-folder-git-url", "Clone from a Git URL…", GitBranch, openFolder.fromGitUrl) : [];
  return children.length > 0 ? [{ id: "open-folder", label: "Open folder…", icon: FolderOpen, onSelect: () => undefined, children }] : [];
}

function registeredEntry(action: CreateAction): MenuEntry {
  // A registered action's key in this platform's form (L7.1: ⌘⇧N / Ctrl+Alt+Shift+N, ⌘⌥N / Ctrl+Alt+N).
  return { id: action.id, label: action.label, icon: action.icon, shortcut: action.shortcut ? platformShortcut(action.shortcut) : undefined, onSelect: action.run };
}

/**
 * Figma L7.1 New… menu (3184:125248): start work (chat, terminal, then registered start actions such as New agent
 * session), make things (New folder, Open folder…, then owners' create actions) and files. Only items with a real action
 * appear; empty sections are dropped.
 */
export function useNewMenuSections({ isFlagOn, newChat, newTerminal, newFolder, newSpace, openFolder }: NewMenuHostActions): MenuSection[] {
  const registered = useRegistry(createActions);
  return useMemo(() => {
    const visible = visibleEntries(registered, isFlagOn).filter((action) => !(newFolder && action.id === FILES_NEW_FOLDER_ID));
    const sections: MenuSection[] = [
      { id: "start", items: [
        ...hostEntry("new-chat", "New chat", MessageSquare, newChat).map((entry) => ({ ...entry, testId: "studio-new-chat" })),
        ...hostEntry("new-terminal", "New terminal", Terminal, newTerminal).map((entry) => ({
          ...entry, testId: "studio-new-terminal", ...(newTerminal?.chooser ? { panel: newTerminal.chooser } : {}),
        })),
        ...visible.filter((action) => action.group === "start").map(registeredEntry),
      ] },
      { id: "create", items: [
        ...hostEntry("new-space", "New space", Layers, newSpace),
        ...hostEntry("new-folder", "New folder", FolderPlus, newFolder),
        ...openFolderEntry(openFolder),
        ...visible.filter((action) => (action.group ?? "create") === "create").map(registeredEntry),
      ] },
      { id: "file", items: visible.filter((action) => action.group === "file").map(registeredEntry) },
    ];
    return sections.filter((section) => section.items.length > 0);
  }, [registered, isFlagOn, newChat, newTerminal, newFolder, newSpace, openFolder]);
}

function scopeEntry(item: MenuEntry, scoped: Readonly<Record<string, () => void>>): MenuEntry {
  const children = item.children?.map((child) => scopeEntry(child, scoped));
  // Own keys only: an unscoped id (or a prototype name) has no handler (the index type says always defined, TS2774).
  const onSelect = Object.hasOwn(scoped, item.id) ? scoped[item.id] : undefined;
  // Menu panels take precedence over onSelect. A scoped row action replaces both global paths.
  return { ...item, ...(onSelect ? { onSelect, panel: undefined } : {}), ...(children ? { children } : {}) };
}

/**
 * A place's New… entries other than New terminal, submenus flattened to their choices, for a "+" that opens the terminal
 * chooser instead (item 7, t1jb): New chat, New folder and From a Git URL stay one click away under it.
 */
export function newMenuExtras(sections: readonly MenuSection[]): { id: string; label: string; icon?: MenuEntry["icon"]; onSelect: () => void }[] {
  const out: { id: string; label: string; icon?: MenuEntry["icon"]; onSelect: () => void }[] = [];
  const add = (item: MenuEntry) => {
    if (item.id === "new-terminal" || item.disabled || item.panel) return;
    if (item.children) { item.children.forEach(add); return; }
    out.push({ id: item.id, label: item.label, ...(item.icon ? { icon: item.icon } : {}), onSelect: item.onSelect });
  };
  for (const section of sections) section.items.forEach(add);
  return out;
}

/**
 * The New… menu for one place (a sidebar computer's or folder's "+"): the named items, submenu children included
 * (`open-folder-git-url`), run the place's own handler instead.
 */
export function scopeNewMenu(sections: readonly MenuSection[], scoped: Readonly<Record<string, () => void>>): MenuSection[] {
  return sections.map((section) => ({ ...section, items: section.items.map((item) => scopeEntry(item, scoped)) }));
}
