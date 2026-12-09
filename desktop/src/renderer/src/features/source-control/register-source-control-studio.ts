import { createFixtureSourceControlPort, registerSourceControlStudio } from "@matrix-os/ui";
import type { StudioHost } from "@matrix-os/ui/studio";
import { desktopAgentsInbox } from "../agents/shared";

/**
 * WS-5 Studio Source control on Electron Desktop (program D22): the right-panel Changes tab (Figma 83.7) and
 * the Source control tab (3h.1), behind studio_v2_chat. Idempotent.
 */
export function registerDesktopSourceControlStudio(host: StudioHost): void {
  // swarm-stub: source-control backend (WS-5, D22) — wire to gateway git routes after the skeleton
  // 3h.4: diff-line comments are batched to this computer's live agents through the Agents inbox.
  registerSourceControlStudio(host, () => createFixtureSourceControlPort(), { store: () => desktopAgentsInbox.store() });
}
