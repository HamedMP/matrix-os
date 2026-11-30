import { Archive } from "lucide-react";
import { Button } from "../Button.js";
import "./desktop-chat.css";

/** Permanent archive entry, outside the sidebar's scrolling history. */
export function ChatArchiveNavRow({ active, disabled, onSelect }: {
  active: boolean;
  disabled?: boolean;
  onSelect(): void;
}) {
  return <div className="desktop-chat-design chat-archive-nav-footer">
    <Button variant="ghost" className="chat-archive-nav-row" aria-current={active ? "page" : undefined} disabled={disabled} onClick={onSelect}>
      <Archive size={15} aria-hidden />
      <span>Archived chats</span>
    </Button>
  </div>;
}
