import { Button } from "@mos/ui/components/button";
import { DesktopContextMenu } from "@mos/ui/components/desktop-context-menu";
import { DesktopShortcut } from "@mos/ui/components/desktop-shortcut";
import { Kbd } from "@mos/ui/components/kbd";
import { ArrowUpRight, Scissors } from "lucide-react";
import { useCallback, type KeyboardEvent } from "react";

import { desktopKeys, matchesDesktopKey } from "./desktop-keys";
import type { DesktopItem, Point } from "./icon-layout";
import type { DesktopItems } from "./item-actions";

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const when = (timestamp: number | undefined, empty: string) => (timestamp ? date.format(timestamp) : empty);

export const DesktopItemPanel = ({
  panel,
  model,
  item,
  point,
  bounds,
}: {
  readonly panel: NonNullable<DesktopItems["panel"]>;
  readonly model: DesktopItems;
  readonly item: DesktopItem;
  readonly point: Point;
  readonly bounds: { readonly width: number; readonly height: number };
}) => {
  const focusClose = useCallback((node: HTMLElement | null) => node?.focus({ preventScroll: true }), []);
  const close = () => {
    model.showPanel(null);
    const tile = [...document.querySelectorAll<HTMLElement>("[data-desktop-item]")].find(
      (element) => element.dataset.desktopItem === item.id,
    );
    tile?.querySelector("button")?.focus({ preventScroll: true });
  };
  const confirm = () => {
    if (model.trash(item))
      document.querySelector<HTMLElement>("[data-desktop-background]")?.focus({ preventScroll: true });
  };
  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (matchesDesktopKey(event, desktopKeys.dismiss)) {
      event.preventDefault();
      close();
    } else if (panel.kind === "trash" && matchesDesktopKey(event, desktopKeys.confirm)) {
      event.preventDefault();
      confirm();
    } else if (panel.kind === "folder" && matchesDesktopKey(event, desktopKeys.paste)) {
      event.preventDefault();
      model.paste(item.id);
    }
  };

  const children =
    panel.kind === "folder" ? model.items.filter((entry) => entry.kind === "app" && entry.folderId === item.id) : [];
  const title = panel.kind === "trash" ? `Move “${item.name}” to Trash?` : item.name;
  return (
    <section
      data-desktop-panel=""
      aria-label={title}
      onKeyDown={keyDown}
      className="desktop-item-panel flex w-64 max-w-full flex-col gap-2 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-md"
      style={{
        left: Math.max(0, Math.min(point.x, bounds.width - 264)),
        top: Math.max(0, Math.min(point.y, bounds.height - 198)),
      }}
    >
      <h2 className="text-heading wrap-break-word">{title}</h2>
      {panel.kind === "info" ? (
        <dl className="grid grid-cols-2 gap-1 text-small">
          <dt className="text-muted-foreground">Kind</dt>
          <dd>{item.kind === "app" ? "App shortcut" : "Desktop folder"}</dd>
          <dt className="text-muted-foreground">Date added</dt>
          <dd>{when(item.addedAt, "Built in")}</dd>
          <dt className="text-muted-foreground">Last opened</dt>
          <dd>{when(item.openedAt, "Never")}</dd>
        </dl>
      ) : null}
      {panel.kind === "trash" ? (
        <p className="text-small text-muted-foreground">
          {item.kind === "app"
            ? "This removes the shortcut. You can still open the app from the launcher."
            : "This removes the folder. Its app shortcuts return to the desktop."}
        </p>
      ) : null}
      {panel.kind === "folder" ? (
        children.length > 0 ? (
          <div className="flex max-h-48 flex-wrap gap-1 overflow-y-auto">
            {children.map((entry) =>
              entry.kind === "app" ? (
                <div key={entry.id} className="w-18">
                  <DesktopContextMenu
                    groups={[
                      [
                        {
                          id: "open",
                          label: "Open",
                          icon: <ArrowUpRight />,
                          shortcut: desktopKeys.open.display,
                          onSelect: () => model.open(entry),
                        },
                        {
                          id: "cut",
                          label: "Cut shortcut",
                          icon: <Scissors />,
                          shortcut: desktopKeys.cut.display,
                          onSelect: () => {
                            model.copy(entry);
                            close();
                          },
                        },
                      ],
                    ]}
                  >
                    <DesktopShortcut
                      label={entry.name}
                      icon={entry.app.icon}
                      selected={false}
                      isNew={!entry.openedAt}
                      size="small"
                      onDoubleClick={() => model.open(entry)}
                      onKeyDown={(event) => {
                        if (matchesDesktopKey(event, desktopKeys.open)) {
                          event.preventDefault();
                          model.open(entry);
                        } else if (matchesDesktopKey(event, desktopKeys.cut)) {
                          event.preventDefault();
                          model.copy(entry);
                          close();
                        }
                      }}
                    />
                  </DesktopContextMenu>
                </div>
              ) : null,
            )}
          </div>
        ) : (
          <p className="text-small text-muted-foreground">Drag app shortcuts here to group them.</p>
        )
      ) : null}
      <div className="flex flex-wrap justify-end gap-1.5">
        {panel.kind === "folder" && model.cut.length > 0 ? (
          <Button onClick={() => model.paste(item.id)}>
            Paste <Kbd>{desktopKeys.paste.display}</Kbd>
          </Button>
        ) : null}
        <Button ref={focusClose} onClick={close}>
          {panel.kind === "trash" ? "Cancel" : "Close"} <Kbd>{desktopKeys.dismiss.display}</Kbd>
        </Button>
        {panel.kind === "trash" ? (
          <Button
            variant="ghost"
            onClick={confirm}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !matchesDesktopKey(event, desktopKeys.confirm)) event.preventDefault();
            }}
          >
            <span className="text-destructive">Move to Trash</span> <Kbd>{desktopKeys.confirm.display}</Kbd>
          </Button>
        ) : null}
      </div>
    </section>
  );
};
