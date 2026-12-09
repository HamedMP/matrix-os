import { LayoutGrid, Plus } from "lucide-react";
import { defineFeature } from "@/platform/feature";
import { RabbitsIcon } from "@matrix-os/studio-ui";
import { KIND, openTemplates, showGallery, startHatch } from "./actions";
import { RabbitsGallery } from "./Gallery";
import { HatchDialog } from "./Hatch";
import { RabbitProfileSurface } from "./Profile";
import { RabbitsSidebar } from "./Sidebar";
import { TemplatesSurface } from "./Templates";
import { useRabbits } from "./store";

/**
 * Rabbits (Figma 75 · R.1, R.2, R.13): the gallery is the home, each rabbit's profile and the
 * templates open as tabs, New rabbit hatches on this computer. Data: gateway `/api/rabbits`.
 */
export default defineFeature({
  id: "rabbits",
  rail: { label: "Rabbits", icon: RabbitsIcon, order: 40, useBadge: () => useRabbits((state) => state.rabbits.some((rabbit) => rabbit.status.state === "needs_you")) },
  sidebar: RabbitsSidebar,
  home: RabbitsGallery,
  surfaces: {
    [KIND.gallery]: { icon: RabbitsIcon, component: RabbitsGallery },
    [KIND.profile]: { icon: RabbitsIcon, component: RabbitProfileSurface },
    [KIND.templates]: { icon: LayoutGrid, component: TemplatesSurface },
  },
  commands: [
    { id: "rabbits.open", title: "Rabbits", group: "Go to", run: (ctx) => showGallery(ctx) },
    { id: "rabbits.new", title: "New rabbit", group: "Rabbits", run: (ctx) => startHatch(ctx) },
    { id: "rabbits.templates", title: "Rabbit templates", group: "Rabbits", run: (ctx) => { ctx.setRail("rabbits"); openTemplates(ctx); } },
  ],
  newTab: [{ id: "rabbits.new", label: "New rabbit", icon: Plus, order: 60, run: (ctx) => startHatch(ctx) }],
  overlays: [HatchDialog],
});
