import { Zap } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { registerStudioCommand, registerTabSurface } from "../../studio/registry/registries.js";
import type { StudioHost } from "../../studio/registry/studio-host.js";
import { FactoryQueue } from "./FactoryQueue.js";

export function registerFactoryPreviews(host: StudioHost, flag: string) {
  const path = "__factory-preview__";
  return [
    registerTabSurface({ id: "builtin:" + path, kind: "builtin", path, title: "Factory", icon: Zap, flag, component: () => <FactoryQueue /> }),
    registerStudioCommand({ id: "team.factory.preview", group: "Team", title: "Preview Factory", keywords: ["queue", "dispatch"], icon: Zap, flag,
      run: () => host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path }, { title: "Factory" }) }),
  ];
}
