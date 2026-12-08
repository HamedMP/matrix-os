/**
 * WS-7's Studio registrations for Web Desktop / Web Canvas, imported once by
 * components/studio/studio-registrations.ts. The rail item and commands are flag-gated by the Studio host.
 */
import { registerBrainStudio } from "@matrix-os/ui/brain-studio";
import { useWindowManager } from "@/hooks/useWindowManager";

registerBrainStudio({ openBrain: () => useWindowManager.getState().openWindow("Brain", "__brain__", 0) });
