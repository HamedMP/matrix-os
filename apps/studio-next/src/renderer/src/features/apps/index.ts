import { AppWindow, LayoutGrid, Store } from "lucide-react";
import { defineFeature } from "@/platform/feature";
import { KIND, openStore } from "./actions";
import { AppSurface } from "./AppSurface";
import { InstallDialog } from "./InstallDialog";
import { AppsSidebar } from "./Sidebar";
import { StoreSurface } from "./StoreSurface";

/**
 * Apps (Figma 79 · Matrix Store 79.1, My apps 79.11, install 79.5-79.8): the computer's apps open in
 * tabs; the Store browses, installs and opens. Data: gateway `/api/apps` and `/api/store/*`.
 */
export default defineFeature({
  id: "apps",
  rail: { label: "Apps", icon: LayoutGrid, order: 70 },
  sidebar: AppsSidebar,
  surfaces: {
    [KIND.store]: { icon: Store, component: StoreSurface },
    [KIND.app]: { icon: AppWindow, component: AppSurface },
  },
  commands: [
    { id: "apps.store", title: "Matrix Store", group: "Apps", run: (ctx) => { ctx.setRail("apps"); openStore(ctx); } },
    { id: "apps.mine", title: "My apps", group: "Apps", run: (ctx) => { ctx.setRail("apps"); openStore(ctx, "mine"); } },
  ],
  newTab: [{ id: "apps.store", label: "Matrix Store", icon: Store, order: 80, run: (ctx) => openStore(ctx) }],
  overlays: [InstallDialog],
});
