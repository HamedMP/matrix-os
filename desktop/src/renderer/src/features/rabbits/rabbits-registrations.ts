import { createElement } from "react";
import { createStudioRabbitNavigation, rabbitsInitialView as hatchView, registerRabbitsStudio } from "@matrix-os/ui/rabbits";
import type { StudioHost, TabSurfaceProps } from "@matrix-os/ui/studio";
import RabbitsTab from "./RabbitsTab";
import { openDesktopRabbitCreation } from "./new-rabbit-chat";

/** Electron Studio registrations for WS-6 (called once from features/studio-registrations.ts). */
export function registerRabbitsDesktopStudio(host: StudioHost): () => void {
  const navigation = createStudioRabbitNavigation();
  function RabbitSurface({ tabRef, active }: TabSurfaceProps) {
    const navigationTarget = navigation.useTarget(active);
    return createElement(RabbitsTab, { initialView: hatchView(tabRef), navigationTarget });
  }
  return registerRabbitsStudio(host, { gallery: RabbitSurface, pane: navigation.Pane, openAgentCreation: openDesktopRabbitCreation });
}
