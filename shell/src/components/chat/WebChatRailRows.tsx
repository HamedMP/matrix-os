"use client";

import { Button } from "@/components/ui/button";
import { PanelLeftIcon, PlusIcon } from "@/lib/hugeicons";

/** Inset of the Chat sidebar's rows; each row adds its own 10px before the icon. */
export const WEB_CHAT_RAIL_INSET = "px-2";

/** The sidebar's first line. The phone drawer closes from inside; wider layouts toggle from the Chat pane, like Electron. */
export function WebChatRailHeader({ mobile, touchIcon, onClose, onNewChat }: { mobile: boolean; touchIcon: string; onClose(): void; onNewChat(): void }) {
  return <div className={`sticky top-0 z-10 flex shrink-0 items-center justify-between bg-background pb-2 pt-3 ${WEB_CHAT_RAIL_INSET}`}>
    {mobile ? <Button variant="ghost" size="icon" aria-label="Close Chat sidebar" className={`${touchIcon} text-muted-foreground hover:text-foreground`} onClick={onClose}>
      <PanelLeftIcon className="size-4" />
    </Button> : null}
    <WebNewChatRow onNewChat={onNewChat} />
  </div>;
}

function WebNewChatRow({ onNewChat }: { onNewChat(): void }) {
  return <Button variant="ghost" className="flex h-8 min-w-0 flex-1 shrink justify-start gap-2.5 px-2.5 text-sm has-[>svg]:px-2.5" onClick={onNewChat} title="New chat">
    <PlusIcon className="size-[15px]" />New chat
  </Button>;
}
