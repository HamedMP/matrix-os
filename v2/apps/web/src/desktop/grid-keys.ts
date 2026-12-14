import type { KeyboardEvent } from "react";

import { desktopKeys, matchesDesktopKey, sizeKeys, sortKeys } from "./desktop-keys";
import type { DesktopSurfaceActions } from "./desktop-menus";
import type { DesktopItems } from "./item-actions";

export const desktopGridKeyDown = (
  event: KeyboardEvent<HTMLDivElement>,
  model: DesktopItems,
  actions: DesktopSurfaceActions,
) => {
  if (
    event.defaultPrevented ||
    event.repeat ||
    !(event.target instanceof Element) ||
    event.target.closest("input,[data-desktop-panel],[role=menu]")
  )
    return;
  const itemId = event.target.closest<HTMLElement>("[data-desktop-item]")?.dataset.desktopItem;
  const item =
    model.placed.find(({ id }) => id === itemId) ?? model.placed.find(({ id }) => model.selected.includes(id));
  const command = [
    { key: desktopKeys.newFolder, run: model.newFolder },
    { key: desktopKeys.newApp, run: actions.newApp },
    { key: desktopKeys.tidy, run: () => model.tidy() },
    { key: desktopKeys.wallpaper, run: actions.wallpaper },
    { key: desktopKeys.settings, run: actions.settings },
    { key: desktopKeys.files, run: actions.files },
    { key: desktopKeys.showDesktop, run: actions.showDesktop },
    { key: desktopKeys.showIcons, run: () => model.update({ showIcons: !model.desktop.showIcons }) },
    { key: desktopKeys.paste, run: () => model.paste() },
    { key: desktopKeys.undo, run: model.undo },
    {
      key: desktopKeys.selectAll,
      run: () => model.select(model.desktop.showIcons ? model.placed.map(({ id }) => id) : []),
    },
    ...sortKeys.map(({ id, key }) => ({ key, run: () => model.tidy(id) })),
    ...sizeKeys.map(({ id, key }) => ({ key, run: () => model.update({ iconSize: id }) })),
    ...(item && model.desktop.showIcons
      ? [
          { key: desktopKeys.open, run: () => model.open(item) },
          { key: desktopKeys.rename, run: () => model.edit(item.id) },
          { key: desktopKeys.info, run: () => model.showPanel({ kind: "info", item }) },
          { key: desktopKeys.trash, run: () => model.showPanel({ kind: "trash", item }) },
          { key: desktopKeys.cut, run: () => model.copy(item) },
        ]
      : []),
  ].find(({ key }) => matchesDesktopKey(event, key));
  if (command) {
    event.preventDefault();
    event.stopPropagation();
    command.run();
  }
};
