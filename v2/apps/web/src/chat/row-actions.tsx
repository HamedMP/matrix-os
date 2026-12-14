import { ContextMenu, type ContextAction } from "@mos/ui/components/context-menu";
import { ArrowDown, ArrowUp, Mail, MailOpen, Pin, PinOff } from "lucide-react";
import type { ReactNode } from "react";

import { swapChats, togglePin, toggleUnread, type ChatTab } from "./tabs";

type Props = {
  tab: ChatTab;
  selected: boolean;
  rows: readonly ChatTab[];
  children: ReactNode;
};

export const RowActions = ({ tab, selected, rows, children }: Props) => {
  if (!tab.open) return children;
  const index = rows.indexOf(tab);
  const actions: ContextAction[] = [
    {
      id: "pin",
      label: tab.pinned ? "Unpin chat" : "Pin chat",
      shortcut: "P",
      icon: tab.pinned ? <PinOff /> : <Pin />,
      onSelect: () => togglePin(tab.id),
    },
  ];
  if (!selected && tab.sessionId)
    actions.push({
      id: "unread",
      label: tab.unread ? "Mark read" : "Mark unread",
      shortcut: "U",
      icon: tab.unread ? <MailOpen /> : <Mail />,
      onSelect: () => toggleUnread(tab.id),
    });
  const before = rows[index - 1],
    after = rows[index + 1];
  if (before)
    actions.push({
      id: "up",
      label: "Move up",
      shortcut: "⌥↑",
      icon: <ArrowUp />,
      onSelect: () => swapChats(tab.id, before.id),
    });
  if (after)
    actions.push({
      id: "down",
      label: "Move down",
      shortcut: "⌥↓",
      icon: <ArrowDown />,
      onSelect: () => swapChats(tab.id, after.id),
    });
  return (
    <div
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          !(event.target instanceof Element) ||
          event.target.getAttribute("role") !== "button"
        )
          return;
        const shortcut = event.altKey
          ? event.key === "ArrowUp"
            ? "⌥↑"
            : event.key === "ArrowDown"
              ? "⌥↓"
              : null
          : event.key.toUpperCase();
        const action = actions.find((candidate) => candidate.shortcut === shortcut);
        if (!action) return;
        event.preventDefault();
        event.stopPropagation();
        action.onSelect(event.currentTarget);
      }}
    >
      <ContextMenu actions={actions}>{children}</ContextMenu>
    </div>
  );
};
