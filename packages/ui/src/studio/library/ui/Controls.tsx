"use client";

import * as Popover from "@radix-ui/react-popover";
import { useMemo, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Checkbox as StudioCheckbox, type CheckboxProps } from "../../../Checkbox";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from "../../../Select";
import { cn } from "../../../cn";
import { Cut } from "./shared";
import "./ui.css";
import "./motion.css";

export function Checkbox({ className, ...props }: Omit<CheckboxProps, "tone">) {
  return <StudioCheckbox {...props} tone="studio" className={cn("st-lib-checkbox", className)} />;
}

export interface ChoiceOption<T extends string | number> { id: T; text: string; disabled?: boolean }

export function Choice<T extends string | number>({ label, value, onChange, options, icon: Mark, compact, display, className, disabled }: {
  label: string; value: T; onChange: (selection: T) => void; options: readonly ChoiceOption<T>[];
  icon?: LucideIcon; compact?: boolean; display?: ReactNode; className?: string; disabled?: boolean;
}) {
  const chosen = options.find(row => row.id === value);
  return (
    <Select value={`id${value}`} onValueChange={selection => {
      const row = options.find(option => `id${option.id}` === selection);
      if (row) onChange(row.id);
    }} disabled={disabled}>
      <SelectTrigger tone="studio" className={cn("st-lib-choice", className)} data-compact={compact || undefined}
        aria-label={label} title={chosen ? `${label} · ${chosen.text}` : label}>
        {Mark && <Mark size={14} aria-hidden />}
        <Cut>{display ?? chosen?.text}</Cut>
      </SelectTrigger>
      <SelectContent className="st-lib-select" position="popper" align="start" collisionPadding={10} sideOffset={5}>
        <SelectGroup>
          <SelectLabel>{label}</SelectLabel>
          {options.map(row => <SelectItem key={row.id} value={`id${row.id}`} disabled={row.disabled} textValue={row.text}>{row.text}</SelectItem>)}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

export function Flyout({ anchor, label, open = true, align = "start", onClose, className, children }: {
  anchor: HTMLElement; label: string; open?: boolean; align?: "start" | "center" | "end"; onClose: () => void; className?: string; children: ReactNode;
}) {
  const virtualRef = useMemo(() => ({ current: anchor }), [anchor]);
  return <Popover.Root open={open} onOpenChange={next => { if (!next) onClose(); }}>
    <Popover.Anchor virtualRef={virtualRef} />
    <Popover.Portal>
      <Popover.Content onPointerDownOutside={event => {
        if (event.target instanceof Node && anchor.contains(event.target)) event.preventDefault();
      }} aria-label={label} className={cn("st-lib-flyout", className)} align={align} sideOffset={6} collisionPadding={8}
        onOpenAutoFocus={event => {
          const content = event.target;
          if (!(content instanceof HTMLElement)) return;
          const preferred = content.querySelector<HTMLElement>("input:not([type=hidden]), textarea");
          if (preferred) { event.preventDefault(); preferred.focus({ preventScroll: true }); }
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          const doc = anchor.ownerDocument;
          if (anchor.isConnected && (doc.activeElement === doc.body
            || event.target instanceof Node && event.target.contains(doc.activeElement))) anchor.focus({ preventScroll: true });
        }}>
        {children}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
