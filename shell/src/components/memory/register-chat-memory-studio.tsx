"use client";

import { useState } from "react";
import { Brain } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { createMemoryClient, MemoryPage } from "@matrix-os/ui";
import { registerStudioCommand, registerTabSurface, studioCommands, tabSurfaces, type StudioHost } from "@matrix-os/ui/studio";
import { webWs5Request } from "@/components/chat/web-ws5-chat-client";

const FLAG = "studio_v2_chat";
const MEMORY_REF = { kind: "builtin" as const, computerId: STUDIO_LOCAL_COMPUTER_ID, path: "__memory__" };

function WebMemoryTab() {
  const [client] = useState(() => createMemoryClient(webWs5Request()));
  return <div className="h-full min-h-0 overflow-hidden"><MemoryPage client={client} /></div>;
}

/** WS-5 Studio registrations on Web (spec 2783 R14.0): the Memory tab and ⌘K "Memory". Idempotent. */
export function registerChatMemoryStudio(host: StudioHost): void {
  if (!tabSurfaces.get("builtin:__memory__")) {
    registerTabSurface({ id: "builtin:__memory__", kind: "builtin", path: "__memory__", title: "Memory", icon: Brain, flag: FLAG, component: WebMemoryTab });
  }
  if (!studioCommands.get("memory.open")) {
    registerStudioCommand({ id: "memory.open", title: "Memory", group: "Navigate", icon: Brain, flag: FLAG,
      keywords: ["remember", "forget", "pin", "what matrix knows"], run: () => host.openTab(MEMORY_REF, { title: "Memory" }) });
  }
}
