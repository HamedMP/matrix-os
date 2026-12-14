import { Dialog } from "@mos/ui/components/dialog";
import { Kbd } from "@mos/ui/components/kbd";
import { useSyncExternalStore } from "react";

import { shortcutGroups } from "./catalog";
import { macDesktop, useBindings } from "./keymap";

const listeners = new Set<() => void>();
let open = false;

export const setShortcutsOpen = (next: boolean) => {
  open = next;
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const ShortcutsSheet = () => {
  const isOpen = useSyncExternalStore(subscribe, () => open);
  const bindings = useBindings();
  return (
    <Dialog width="lg" open={isOpen} onOpenChange={setShortcutsOpen} title="Keyboard shortcuts">
      <div className="grid grid-cols-2 gap-x-8 gap-y-4 text-body">
        {shortcutGroups(bindings, macDesktop).map((group) => (
          <section key={group.id} className="flex flex-col">
            <h3 className="mb-1 text-small text-muted-foreground">{group.title}</h3>
            {group.shortcuts.map((shortcut) => (
              <div key={shortcut.id} className="flex min-h-row items-center justify-between gap-4 py-1">
                <span className="min-w-0 text-pretty">{shortcut.label}</span>
                <Kbd>{shortcut.keys.join("")}</Kbd>
              </div>
            ))}
          </section>
        ))}
      </div>
      <p className="mt-4 text-small text-muted-foreground">
        Hold {bindings.place} for top tabs, {bindings.session} for left tabs or {bindings.computer} for computers. While
        typing, use ⌘⇧C, ⌘⇧P or ⌘⇧S to pick a computer, project or Space.
      </p>
    </Dialog>
  );
};
