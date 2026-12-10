import { Globe, Plug } from "lucide-react";
import { createElement } from "react";
import { Icon } from "@matrix-os/studio-ui";
import { defineFeature, type StatusItem } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { lazyPreloaded } from "@/platform/lazy";
import { useWorkspace } from "@/platform/workspace";
import { PortsPopover } from "./PortsPopover";
import { portsLabel, useComputerPorts, usePreviewComputer } from "./ports";

const PreviewPanel = lazyPreloaded(() => import("./PreviewPanel"), "PreviewPanel");

/** Status bar "2 ports" (Figma 3088:39504) for the computer you work on; opens 17.3 Ports. */
function usePortsItem(): StatusItem | null {
  const computer = usePreviewComputer();
  const ports = useComputerPorts(fixtureActive("figma") ? null : computer);
  const label = portsLabel(ports?.steady.length ?? 0);
  if (!label) return null;
  return { icon: createElement(Icon, { icon: Plug, size: 12, className: "text-text-muted" }), label, title: "Dev servers on this computer", popover: PortsPopover };
}

/**
 * Right panel · Preview (Figma 3b.15): the dev server of the computer you work on, beside your
 * terminal or chat. Opened from the panel strip, the palette (`preview.open`), ⌘J's last tab
 * or the status bar's ports (17.3).
 */
export default defineFeature({
  id: "preview",
  rightPanels: [{ id: "preview", title: "Preview", component: PreviewPanel, icon: Globe, order: 40, width: 480 }],
  statusItems: [{ id: "preview.ports", side: "right", order: 30, useItem: usePortsItem }],
  commands: [
    { id: "preview.open", title: "Preview a dev server", group: "Browser", icon: Globe, run: () => useWorkspace.getState().showRightPanel("preview") },
  ],
});
