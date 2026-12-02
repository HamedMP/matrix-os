import type { ComponentProps, ReactNode } from "react";
import {
  ArrowBigUp, ArrowDown, ArrowLeft, ArrowRight, ArrowRightToLine, ArrowUp, ChevronUp, Command, CornerDownLeft, Delete, Option,
  type LucideIcon,
} from "lucide-react";
import type { ShortcutPlatform } from "@matrix-os/contracts/keyboard-shortcuts";
import { cn } from "./cn.js";

/** One key. Same parts and sizes as shadcn's Kbd; styles live in styles.css. */
export function Kbd({ className, ...props }: ComponentProps<"kbd">) {
  return <kbd data-slot="kbd" className={cn("matrix-kbd", className)} {...props} />;
}

/** Keys pressed together. */
export function KbdGroup({ className, ...props }: ComponentProps<"kbd">) {
  return <kbd data-slot="kbd-group" className={cn("matrix-kbd-group", className)} {...props} />;
}

const MAC_ICONS: Readonly<Record<string, LucideIcon>> = {
  Cmd: Command, Ctrl: ChevronUp, Alt: Option, Shift: ArrowBigUp, Tab: ArrowRightToLine, Backspace: Delete,
};
const ICONS: Readonly<Record<string, LucideIcon>> = {
  Enter: CornerDownLeft, Up: ArrowUp, Down: ArrowDown, Left: ArrowLeft, Right: ArrowRight,
};

/** Draws one binding part ("Cmd", "Enter", "K"). Icons, because macOS shows some key characters as emoji. */
export function KeyGlyph({ part, platform }: { part: string; platform: ShortcutPlatform }): ReactNode {
  const Icon = ICONS[part] ?? (platform === "mac" ? MAC_ICONS[part] : undefined);
  return Icon ? <Icon aria-hidden="true" data-key={part} size={12} strokeWidth={2} /> : part;
}

/** A whole binding, such as "Cmd+Enter", one key cap per part. */
export function KbdBinding({ binding, platform }: { binding: string; platform: ShortcutPlatform }) {
  return (
    <KbdGroup aria-hidden="true">
      {binding.split("+").map((part) => <Kbd key={part}><KeyGlyph part={part} platform={platform} /></Kbd>)}
    </KbdGroup>
  );
}
