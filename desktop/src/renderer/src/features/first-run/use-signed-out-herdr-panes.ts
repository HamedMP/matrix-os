import { useEffect, useMemo, useState } from "react";
import type { SidebarComputerSource, SidebarTerminalSource } from "@matrix-os/ui/studio";
import { terminalDisplayLabel } from "@matrix-os/ui/studio/model";
import type { StudioHerdrDiscovery, StudioHerdrPaneRef } from "../../../../shared/studio-herdr-discovery";
import { invoke } from "../../lib/operator";

const PREFIX = "studio-herdr:";
export const isStudioHerdrPane = (id: string) => id.startsWith(PREFIX);

interface DiscoveredPane {
  ref: StudioHerdrPaneRef;
  terminal: SidebarTerminalSource;
}

type ReadyDiscovery = Extract<StudioHerdrDiscovery, { status: "ready" }>;

function discoveredPanes(profileId: string, discovery: ReadyDiscovery): ReadonlyMap<string, DiscoveredPane> {
  // The protocol caps the number of sessions and panes; this reflects only the current inventory.
  const panes = new Map<string, DiscoveredPane>();
  for (const source of discovery.sessions) {
    if (source.status !== "ready") continue;
    const { session, coreId } = source;
    const omitted = new Set(source.omissions?.map(({ address }) => address));
    const scope = `${profileId}/${session}/${coreId}`;
    for (const pane of source.terminals) {
      const { address, createdAtMs, space, tab, agent } = pane;
      if (omitted.has(address) || !space?.name || !tab?.name) continue;
      const id = `${PREFIX}${scope}/${address}/${createdAtMs}`;
      panes.set(id, {
        ref: { profileId, session, coreId, address, createdAtMs },
        terminal: {
          id, title: terminalDisplayLabel(pane.name) ?? tab.name, status: "idle", foregroundAgent: agent ?? null,
          workspaceTab: { workspaceId: `${PREFIX}${scope}/${space.id}`, workspaceName: space.name,
            tabId: `${PREFIX}${scope}/${space.id}/${tab.id}`, tabName: tab.name },
        },
      });
    }
  }
  return panes;
}

const EMPTY: ReadonlyMap<string, DiscoveredPane> = new Map();

export function useSignedOutHerdrPanes(profileId: string | undefined) {
  const [inventory, setInventory] = useState<{ profileId: string; discovery: ReadyDiscovery }>();
  useEffect(() => {
    if (!profileId || /^win/i.test(navigator.platform) || !window.operator?.localTerminalStream) return;
    let active = true;
    let request = 0;
    const refresh = () => {
      const current = ++request;
      void invoke("studio:herdr-discover", {}).then((discovery) => {
        if (!active || current !== request || discovery.status !== "ready") return;
        setInventory((previous) => {
          const known = previous?.profileId === profileId ? previous.discovery.sessions : [];
          // An unavailable session is not an authoritative removal. Main still verifies any new attach.
          const sessions = discovery.sessions.map((session) => session.status === "ready" ? session
            : known.find((entry) => entry.session === session.session && entry.status === "ready") ?? session);
          return { profileId, discovery: { ...discovery, sessions } };
        });
      }).catch((error: unknown) => {
        if (!active || current !== request) return;
        console.warn("[studio] Herdr discovery unavailable", error instanceof Error ? error.name : "UnknownError");
      });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { active = false; window.removeEventListener("focus", refresh); };
  }, [profileId]);
  return useMemo(() => profileId && inventory?.profileId === profileId
    ? discoveredPanes(profileId, inventory.discovery) : EMPTY, [profileId, inventory]);
}

export function withDiscoveredHerdrPanes(computer: SidebarComputerSource, panes: ReturnType<typeof useSignedOutHerdrPanes>): SidebarComputerSource {
  return computer.id === "local" && panes.size > 0
    ? { ...computer, terminals: [...computer.terminals, ...Array.from(panes.values(), ({ terminal }) => terminal)] }
    : computer;
}
