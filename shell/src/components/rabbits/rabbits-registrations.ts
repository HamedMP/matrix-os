import { createElement } from "react";
import { rabbitsInitialView as hatchView, registerRabbitsStudio } from "@matrix-os/ui/rabbits";
import type { StudioHost } from "@matrix-os/ui/studio";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { ShellRabbitsTab } from "./RabbitsTab";

/**
 * Web Studio registrations for WS-6 (called once from components/studio/studio-registrations.ts).
 * Windows on Web Desktop/Canvas go through WS-9's registry (rabbits-builtin.tsx); this is the Studio tab.
 */
export function registerRabbitsWebStudio(host: StudioHost): () => void {
  return registerRabbitsStudio(host, { gallery: ({ tabRef }) => createElement(ShellRabbitsTab, {
    initialView: hatchView(tabRef),
    onOpenChat: (chatId: string) => host.openTab({ kind: "chat", computerId: STUDIO_LOCAL_COMPUTER_ID, chatId }, { focus: true }),
  }) });
}
