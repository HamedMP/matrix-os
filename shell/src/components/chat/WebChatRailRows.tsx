"use client";

import { Button } from "@/components/ui/button";
import { PlusIcon } from "@/lib/hugeicons";

/** Inset of the Chat sidebar's rows; each row adds its own 10px before the icon. */
export const WEB_CHAT_RAIL_INSET = "px-2";

export function WebNewChatRow({ onNewChat }: { onNewChat(): void }) {
  return <Button variant="ghost" className="flex h-8 w-full justify-start gap-2.5 px-2.5 text-sm has-[>svg]:px-2.5" onClick={onNewChat} title="New chat">
    <PlusIcon className="size-[15px]" />New chat
  </Button>;
}
