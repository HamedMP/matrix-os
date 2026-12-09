import { createFixtureSourceControlPort, registerSourceControlStudio } from "@matrix-os/ui";
import type { StudioHost } from "@matrix-os/ui/studio";

/**
 * WS-5 Studio Source control on Web (program D22): the right-panel Changes tab (Figma 83.7) and the Source
 * control tab (3h.1), behind studio_v2_chat. Idempotent.
 */
export function registerWebSourceControlStudio(host: StudioHost): void {
  // swarm-stub: source-control backend (WS-5, D22) — wire to gateway git routes after the skeleton
  registerSourceControlStudio(host, () => createFixtureSourceControlPort());
}
