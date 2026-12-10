import { createElement } from "react";
import { createStudioRabbitNavigation, rabbitsInitialView as hatchView, registerRabbitsStudio } from "@matrix-os/ui/rabbits";
import type { StudioHost, TabSurfaceProps } from "@matrix-os/ui/studio";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { ShellRabbitsTab } from "./RabbitsTab";

/**
 * Web Studio registrations for WS-6 (called once from components/studio/studio-registrations.ts).
 * Windows on Web Desktop/Canvas go through WS-9's registry (rabbits-builtin.tsx); this is the Studio tab.
 */
export function registerRabbitsWebStudio(host: StudioHost): () => void {
  const navigation = createStudioRabbitNavigation();
  const onOpenChat = (chatId: string) => host.openTab({ kind: "chat", computerId: STUDIO_LOCAL_COMPUTER_ID, chatId }, { focus: true });
  function RabbitSurface({ tabRef, active }: TabSurfaceProps) {
    const navigationTarget = navigation.useTarget(active);
    const launchKey = tabRef.kind === "builtin" ? tabRef.params?.hatchLaunch : undefined;
    return createElement(ShellRabbitsTab, { key: launchKey, initialView: hatchView(tabRef), onOpenChat, navigationTarget, studio: true });
  }
  return registerRabbitsStudio(host, { gallery: RabbitSurface, hatch: RabbitSurface, pane: navigation.Pane });
}
