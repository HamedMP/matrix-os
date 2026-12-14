import { Dialog } from "@mos/ui/components/dialog";
import { Kbd } from "@mos/ui/components/kbd";
import { useSyncExternalStore } from "react";

import { useBindings } from "./keymap";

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

const Row = ({ label, keys }: { label: string; keys: string }) => (
  <div className="flex h-row items-center justify-between gap-4">
    <span>{label}</span>
    <Kbd>{keys}</Kbd>
  </div>
);

export const ShortcutsSheet = () => {
  const isOpen = useSyncExternalStore(subscribe, () => open);
  const bindings = useBindings();
  return (
    <Dialog open={isOpen} onOpenChange={setShortcutsOpen} title="Keyboard shortcuts">
      <div className="grid grid-cols-2 gap-x-8 gap-y-4">
        <section className="flex flex-col">
          <h3 className="mb-1 text-small text-muted-foreground">Places</h3>
          <Row label="Go to place tab" keys={`${bindings.place}1–9`} />
          <Row label="Close place tab" keys="⌘W" />
          <Row label="Current overview" keys="⌘0" />
          <Row label="Back / Forward" keys="⌘[ / ⌘]" />
        </section>
        <section className="flex flex-col">
          <h3 className="mb-1 text-small text-muted-foreground">Computers</h3>
          <Row label="Go to computer" keys={`${bindings.computer}1–9`} />
        </section>
        <section className="flex flex-col">
          <h3 className="mb-1 text-small text-muted-foreground">Window</h3>
          <Row label="Toggle sidebar" keys="⌘B" />
          <Row label="Studio / Desktop" keys="⌘⇧D" />
          <Row label="Settings" keys="⌘," />
          <Row label="Shortcuts" keys="?" />
        </section>
      </div>
      <p className="mt-4 text-small text-muted-foreground">
        Hold {bindings.place} to number place tabs, or {bindings.computer} to number computers.
      </p>
    </Dialog>
  );
};
