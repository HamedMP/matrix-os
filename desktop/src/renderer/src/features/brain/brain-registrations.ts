/**
 * WS-7's Studio registrations for Electron Desktop, imported once by features/studio-registrations.ts.
 * The rail item and commands are flag-gated by the Studio host (`studio_v2_brain`).
 */
import { lazy } from "react";
import { registerTabSurface } from "@matrix-os/ui/studio";
import { registerBrainStudio } from "@matrix-os/ui/brain-studio";
import { useTabs } from "../../stores/tabs";

const BrainView = lazy(() => import("./BrainView"));

registerBrainStudio({ openBrain: () => useTabs.getState().openTab({ kind: "brain", title: "Brain" }) });
registerTabSurface({ id: "builtin:__brain__", kind: "builtin", path: "__brain__", component: BrainView, flag: "studio_v2_brain" });
