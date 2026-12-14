import { changeTab } from "./store";
import { leaf } from "./tree";
import { adjacent, equalize, redock, separate, type DropZone, type Edge } from "./rearrange";

export const dockPane = (key: string, from: string, to: string, zone: DropZone) =>
  changeTab(key, (tab) => ({
    ...tab,
    tree: redock(tab.tree, from, to, zone),
    focused: from,
    zoomed: false,
  }));

export const toward = (key: string, direction: Edge, swap: boolean) =>
  changeTab(key, (tab) => {
    const target = adjacent(tab.tree, tab.focused, direction);
    if (!target) return tab;
    return swap
      ? { ...tab, tree: redock(tab.tree, tab.focused, target, "swap"), zoomed: false }
      : { ...tab, focused: target };
  });

export const balance = (key: string) => changeTab(key, (tab) => ({ ...tab, tree: equalize(tab.tree), zoomed: false }));

export const moveToTab = (key: string) =>
  changeTab(key, (tab, workspace) => {
    const remaining = separate(tab.tree, tab.focused);
    if (!remaining || workspace.tabs.length >= 32) return tab;
    const id = "tab-" + crypto.randomUUID();
    return {
      tabs: [
        ...workspace.tabs.map((t) => (t.id === tab.id ? { ...tab, ...remaining } : t)),
        { id, tree: leaf(tab.focused), focused: tab.focused, zoomed: false },
      ],
      selected: id,
    };
  });
