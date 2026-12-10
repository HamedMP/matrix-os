import { Globe } from "lucide-react";
import { defineFeature } from "@/platform/feature";
import { lazyPreloaded } from "@/platform/lazy";
import { useWorkspace } from "@/platform/workspace";

const PreviewPanel = lazyPreloaded(() => import("./PreviewPanel"), "PreviewPanel");

/**
 * Right panel · Preview (Figma 3b.15): the dev server of the computer you work on, beside your
 * terminal or chat. Opened from the panel strip, the palette (`preview.open`) or ⌘J's last tab.
 */
export default defineFeature({
  id: "preview",
  rightPanels: [{ id: "preview", title: "Preview", component: PreviewPanel, icon: Globe, order: 40, width: 480 }],
  commands: [
    { id: "preview.open", title: "Preview a dev server", group: "Browser", icon: Globe, run: () => useWorkspace.getState().showRightPanel("preview") },
  ],
});
