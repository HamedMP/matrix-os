import { AppWindow, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Layers, Pencil, Pin, PinOff, X } from "lucide-react";
import type { MenuSection } from "../../shell/Menu.js";

export interface TabActions {
  pinned?: boolean;
  onPin?: () => void;
  onMoveBefore?: () => void;
  onMoveAfter?: () => void;
  onDetach?: () => void;
  onEdit?: { label: string; select: () => void };
  onAddToSpace?: () => void;
  onClose?: () => void;
}

export function tabActions(actions: TabActions, vertical: boolean): MenuSection[] {
  const { pinned, onPin, onMoveBefore, onMoveAfter, onDetach, onEdit, onAddToSpace, onClose } = actions;
  const items: MenuSection["items"][number][] = [];
  if (onPin) items.push({ id: "pin", icon: pinned ? PinOff : Pin, label: pinned ? "Unpin tab" : "Pin tab", onSelect: onPin });
  items.push(
    { id: "before", icon: vertical ? ArrowUp : ArrowLeft, label: vertical ? "Move up" : "Move left",
      disabled: !onMoveBefore, onSelect: () => onMoveBefore?.() },
    { id: "after", icon: vertical ? ArrowDown : ArrowRight, label: vertical ? "Move down" : "Move right",
      disabled: !onMoveAfter, onSelect: () => onMoveAfter?.() },
  );
  if (onDetach) items.push({ id: "window", icon: AppWindow, label: "Open in new window", onSelect: onDetach });
  if (onEdit) items.push({ id: "edit", icon: Pencil, label: onEdit.label, onSelect: onEdit.select });
  if (onAddToSpace) items.push({ id: "space", icon: Layers, label: "Add to Space", onSelect: onAddToSpace });
  if (onClose) items.push({ id: "close", icon: X, label: "Close tab", onSelect: onClose });
  return [{ id: "tab", items }];
}
