import { ContextMenu as Menu } from "@base-ui/react/context-menu";
import type { KeyboardEvent, ReactNode } from "react";

import { cn } from "../lib/utils";
import { Kbd } from "./kbd";

type MenuLabel = {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly shortcut: string;
};

type MenuChoice = MenuLabel & { readonly onSelect: () => void };
type DesktopMenuAction = MenuLabel &
  (
    | { readonly onSelect: () => void; readonly danger?: boolean; readonly disabled?: boolean }
    | { readonly choices: readonly MenuChoice[]; readonly value?: string | null }
  );

const row =
  "flex h-row cursor-default items-center gap-2 rounded-sm px-2 text-body outline-none select-none data-highlighted:bg-accent data-disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0";
const popup =
  "flex min-w-48 origin-(--transform-origin) flex-col rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md outline-none transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0";

const Label = ({ item }: { readonly item: MenuLabel }) => (
  <>
    {item.icon}
    <span className="min-w-0 flex-1 truncate">{item.label}</span>
    <Kbd className="ml-3">{item.shortcut}</Kbd>
  </>
);

const openFromKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
  if (event.defaultPrevented || (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
  if (!(event.target instanceof HTMLElement)) return;
  event.preventDefault();
  const bounds = event.target.getBoundingClientRect();
  event.target.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: bounds.left + Math.min(bounds.width / 2, 24),
      clientY: bounds.top + Math.min(bounds.height / 2, 24),
    }),
  );
};

const DesktopContextMenu = ({
  groups,
  children,
  onOpenChange,
  fill = false,
}: {
  readonly groups: readonly (readonly DesktopMenuAction[])[];
  readonly children: ReactNode;
  readonly fill?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}) => (
  <Menu.Root onOpenChange={onOpenChange}>
    <Menu.Trigger className={fill ? "size-full" : "min-w-0"} onKeyDown={openFromKeyboard}>
      {children}
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner className="z-50 outline-none">
        <Menu.Popup className={popup}>
          {groups
            .filter((group) => group.length > 0)
            .map((group) => (
              <Menu.Group key={group[0]?.id} className="border-t border-border py-0.5 first:border-t-0">
                {group.map((item) =>
                  "choices" in item ? (
                    <Menu.SubmenuRoot key={item.id}>
                      <Menu.SubmenuTrigger className={row}>
                        <Label item={item} />
                      </Menu.SubmenuTrigger>
                      <Menu.Portal>
                        <Menu.Positioner className="z-50 outline-none" sideOffset={4}>
                          <Menu.Popup className={popup}>
                            <Menu.RadioGroup value={item.value ?? ""}>
                              {item.choices.map((choice) => (
                                <Menu.RadioItem
                                  key={choice.id}
                                  value={choice.id}
                                  closeOnClick
                                  className={row}
                                  onClick={choice.onSelect}
                                >
                                  <span className="w-4 text-center">
                                    <Menu.RadioItemIndicator>✓</Menu.RadioItemIndicator>
                                  </span>
                                  <Label item={choice} />
                                </Menu.RadioItem>
                              ))}
                            </Menu.RadioGroup>
                          </Menu.Popup>
                        </Menu.Positioner>
                      </Menu.Portal>
                    </Menu.SubmenuRoot>
                  ) : (
                    <Menu.Item
                      key={item.id}
                      className={cn(row, item.danger && "text-destructive")}
                      disabled={item.disabled}
                      onClick={item.onSelect}
                    >
                      <Label item={item} />
                    </Menu.Item>
                  ),
                )}
              </Menu.Group>
            ))}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
);

const DesktopBackgroundTrigger = ({ clearSelection }: { readonly clearSelection: () => void }) => (
  <button
    type="button"
    aria-label="Desktop background"
    aria-haspopup="menu"
    aria-keyshortcuts="Shift+F10"
    data-desktop-background=""
    className="size-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    onClick={(event) => {
      if (event.detail === 0) clearSelection();
    }}
  />
);

export { DesktopBackgroundTrigger, DesktopContextMenu, type DesktopMenuAction };
