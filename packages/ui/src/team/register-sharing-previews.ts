import { Laptop, LockKeyhole } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { registerStudioCommand, registerTabSurface } from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { TeamShareOfflinePreview, TeamSharePeoplePreview } from "./TeamSharingPreviews.js";

const previews = [
  { name: "people", title: "Preview sharing access", icon: LockKeyhole, component: TeamSharePeoplePreview },
  { name: "offline", title: "Preview offline shared item", icon: Laptop, component: TeamShareOfflinePreview },
];

export function registerTeamSharingPreviews(host: StudioHost, flag: string) {
  return previews.flatMap(({ name, title, icon, component }) => {
    const path = `__team-sharing-${name}-preview__`;
    return [
      registerTabSurface({ id: `builtin:${path}`, kind: "builtin", path, title, icon, flag, railId: "team", component }),
      registerStudioCommand({ id: `team.sharing.${name}.preview`, group: "Team", title, icon, flag, keywords: ["share", name],
        run: () => host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path }, { title }) }),
    ];
  });
}
