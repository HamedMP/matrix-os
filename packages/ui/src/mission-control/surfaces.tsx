import type { AgentsMissionClient } from "@matrix-os/client";
import type { SettingsPageProps } from "../settings/registry.js";
import type { TabSurfaceProps } from "../studio/registry/registries.js";
import { useMissionClient } from "./default-client.js";
import { MissionControlApp } from "./MissionControlApp.js";
import { PermissionRulesPage } from "./PermissionRulesPage.js";

const clientKeys = new WeakMap<AgentsMissionClient, number>();
let nextKey = 0;

/** A stable key per client object, so a reconnect or computer switch remounts the surface with fresh state. */
function keyOf(client: AgentsMissionClient): number {
  let key = clientKeys.get(client);
  if (key === undefined) {
    nextKey += 1;
    key = nextKey;
    clientKeys.set(client, key);
  }
  return key;
}

/** The `__mission-control__` surface on every host, bound to the tab's computer (the local one in Web Desktop/Canvas windows). */
export function MissionControlSurface(props: Partial<TabSurfaceProps>) {
  const client = useMissionClient(props.tabRef?.computerId);
  return <MissionControlApp key={keyOf(client)} client={client} />;
}

/** Settings › Permission rules (85.9). */
export function PermissionRulesSettingsPage(_props: SettingsPageProps) {
  const client = useMissionClient();
  return <PermissionRulesPage key={keyOf(client)} client={client} />;
}
