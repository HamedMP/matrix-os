import { DesktopBackgroundTrigger, DesktopContextMenu } from "@mos/ui/components/desktop-context-menu";
import { DesktopShortcut } from "@mos/ui/components/desktop-shortcut";
import { FileIcon } from "@mos/ui/components/file-icon";
import { FileNameInput } from "@mos/ui/components/file-name-input";

import { backgroundMenu, itemMenu, type DesktopSurfaceActions } from "./desktop-menus";
import { desktopGridKeyDown } from "./grid-keys";
import { useGridPointer } from "./grid-pointer";
import { pointFor } from "./icon-layout";
import { DesktopItemPanel } from "./item-panel";
import type { DesktopItems } from "./item-actions";
import type { Area } from "./windows";

export const DesktopGrid = ({
  area,
  model,
  actions,
  photo,
}: {
  readonly area: Area;
  readonly model: DesktopItems;
  readonly actions: DesktopSurfaceActions;
  readonly photo: boolean;
}) => {
  const gesture = useGridPointer(model);
  const { desktop, panel, grid, placed, selected, editing } = model;
  const dropTarget = gesture.drag ? model.folderAt(gesture.drag.ids, gesture.drag.delta) : undefined;
  const anchor = desktop.showIcons && panel ? placed.find((item) => item.id === panel.item.id) : undefined;
  return (
    <div
      className="desktop-grid"
      onPointerDown={gesture.down}
      onPointerMove={gesture.move}
      onPointerUp={gesture.stop}
      onPointerCancel={(event) => gesture.stop(event, true)}
      onKeyDown={(event) => desktopGridKeyDown(event, model, actions)}
    >
      <div className="desktop-background">
        <DesktopContextMenu groups={backgroundMenu(model, actions)} fill>
          <DesktopBackgroundTrigger clearSelection={() => model.select([])} />
        </DesktopContextMenu>
      </div>
      {desktop.showIcons
        ? placed.map((item) => {
            const { x, y } = pointFor(item.cell, grid);
            const delta = gesture.drag?.ids.includes(item.id) ? gesture.drag.delta : null;
            return (
              <div
                key={item.id}
                data-desktop-item={item.id}
                data-cut={model.cut.includes(item.id) || undefined}
                data-moving={delta !== null || undefined}
                className="desktop-item"
                style={{
                  left: x,
                  top: y,
                  width: grid.width - 4,
                  translate: delta ? `${delta.x}px ${delta.y}px` : undefined,
                }}
              >
                <DesktopContextMenu
                  groups={itemMenu(item, model)}
                  onOpenChange={(open) => {
                    if (open && !selected.includes(item.id)) model.select([item.id]);
                  }}
                >
                  <DesktopShortcut
                    label={item.name}
                    icon={item.kind === "app" ? item.app.icon : <FileIcon kind="folder" />}
                    size={desktop.iconSize}
                    photo={photo}
                    selected={selected.includes(item.id) || dropTarget?.id === item.id}
                    isNew={item.kind === "app" && !item.openedAt}
                    onClick={(event) => {
                      if (event.detail === 0) model.select([item.id]);
                    }}
                    onDoubleClick={() => {
                      if (!gesture.didDrag()) model.open(item);
                    }}
                    editor={
                      editing === item.id ? (
                        <FileNameInput
                          key={item.name}
                          label={`Rename ${item.name}`}
                          initial={item.name}
                          folder={item.kind === "folder"}
                          layout="tile"
                          onCommit={(name) => model.rename(item, name)}
                          onCancel={() => model.edit(null)}
                        />
                      ) : null
                    }
                  />
                </DesktopContextMenu>
              </div>
            );
          })
        : null}
      {gesture.box ? <div aria-hidden="true" className="desktop-selection" style={gesture.box} /> : null}
      {panel && anchor ? (
        <DesktopItemPanel
          key={`${panel.kind}:${anchor.id}`}
          item={anchor}
          panel={panel}
          model={model}
          point={pointFor({ ...anchor.cell, column: anchor.cell.column + 1 }, grid)}
          bounds={area}
        />
      ) : null}
    </div>
  );
};
