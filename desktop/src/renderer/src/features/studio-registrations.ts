/**
 * Electron Desktop's Studio registration host (spec 2781 R12, program D12). Imported once from App.tsx
 * before the first render. Each workstream adds ONE import line below for its own registration module;
 * the module exports `register<Name>Studio(host: StudioHost)` and is called below with the shared host
 * (`host.openTab(ref)`, `host.openSettings(pageId)`; program D13).
 */
import { registerStudioBuiltins, registerStudioCommand, registerStudioInboxSurface, registerStudioSpacePage, studioHost } from "@matrix-os/ui/studio";
import { Rabbit } from "lucide-react";
import { bindDesktopStudioHost } from "./studio/desktop-studio-host";
import { NEW_RABBIT_FLAG, openDesktopNewRabbit } from "./studio/new-rabbit";
import { registerBrainStudio } from "./brain/brain-registrations";
import { registerNativeTabPathAdapter } from "./desktop-shell/native-os-view-persistence";
import { studioNativeTabPathAdapter } from "./studio/studio-native-path-adapter";

import { registerSchedulesDesktopStudio } from "./schedules/schedules-studio";

const host = studioHost.host;
registerStudioBuiltins();
registerStudioSpacePage();
registerStudioInboxSurface();
bindDesktopStudioHost();
registerStudioCommand({ id: "rabbits.new", title: "New rabbit", group: "Rabbits", icon: Rabbit,
  flag: NEW_RABBIT_FLAG, keywords: ["create", "agent"], run: openDesktopNewRabbit });

// ── Workstream registrations: add your import at the top and one call here, e.g. ──
registerBrainStudio(host);
registerNativeTabPathAdapter(studioNativeTabPathAdapter);
registerSchedulesDesktopStudio(host);
