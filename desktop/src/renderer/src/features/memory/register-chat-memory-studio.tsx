import { useMemo } from "react";
import { Brain } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { createMemoryClient, MemoryPage } from "@matrix-os/ui";
import { registerStudioCommand, registerTabSurface, studioCommands, tabSurfaces, type StudioHost } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { desktopWs5Request } from "../chat/use-desktop-chat-branching";

const FLAG = "studio_v2_chat";
const MEMORY_REF = { kind: "builtin" as const, computerId: STUDIO_LOCAL_COMPUTER_ID, path: "__memory__" };

function DesktopMemoryTab() {
  const api = useConnection((state) => state.api);
  const client = useMemo(() => (api ? createMemoryClient(desktopWs5Request(api)) : null), [api]);
  if (!client) return <p className="p-6 text-sm" style={{ color: "var(--text-secondary)" }}>Connect to a computer to see what Matrix remembers.</p>;
  return <div className="h-full min-h-0 overflow-hidden"><MemoryPage client={client} /></div>;
}

/** WS-5 Studio registrations on Electron Desktop (spec 2783 R14.0): the Memory tab and ⌘K "Memory". Idempotent. */
export function registerChatMemoryStudio(host: StudioHost): void {
  if (!tabSurfaces.get("builtin:__memory__")) {
    registerTabSurface({ id: "builtin:__memory__", kind: "builtin", path: "__memory__", title: "Memory", icon: Brain, flag: FLAG, component: DesktopMemoryTab });
  }
  if (!studioCommands.get("memory.open")) {
    registerStudioCommand({ id: "memory.open", title: "Memory", group: "Navigate", icon: Brain, flag: FLAG,
      keywords: ["remember", "forget", "pin", "what matrix knows"], run: () => host.openTab(MEMORY_REF, { title: "Memory" }) });
  }
}
