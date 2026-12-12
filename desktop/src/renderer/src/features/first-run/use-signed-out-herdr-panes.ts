import { useEffect, useEffectEvent, useMemo, useState } from "react";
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
type Session = ReadyDiscovery["sessions"][number];

const scopeFor = (profileId: string, session: string, coreId: string) => `${PREFIX}${profileId}/${session}/${coreId}`;
const paneId = (scope: string, address: string, createdAtMs: number) => `${scope}/${address}/${createdAtMs}`;

function reconcileSession(profileId: string, session: Session, previous: Session | undefined, openIds: ReadonlySet<string>): Session {
  if (previous?.status !== "ready") return session;
  if (session.status !== "ready") return previous;
  if (!session.truncated || session.coreId !== previous.coreId) return session;
  const observed = new Set(session.terminals.map(({ address }) => address));
  for (const { address } of session.omissions ?? []) observed.add(address);
  const scope = scopeFor(profileId, session.session, session.coreId);
  // Keep the open views missing from this partial snapshot. A disposition for the address still wins.
  const unseen = previous.terminals.filter(({ address, createdAtMs }) => !observed.has(address)
    && openIds.has(paneId(scope, address, createdAtMs)));
  return unseen.length ? { ...session, terminals: [...session.terminals, ...unseen] } : session;
}

function discoveredPanes(profileId: string, discovery: ReadyDiscovery): ReadonlyMap<string, DiscoveredPane> {
  // The producer caps the inventory. Partial readback can retain only the host's bounded open views.
  const panes = new Map<string, DiscoveredPane>();
  for (const source of discovery.sessions) {
    if (source.status !== "ready") continue;
    const { session, coreId } = source;
    const omitted = new Set(source.omissions?.map(({ address }) => address));
    const scope = scopeFor(profileId, session, coreId);
    for (const pane of source.terminals) {
      const { address, createdAtMs, space, tab, agent } = pane;
      if (omitted.has(address) || !space?.name || !tab?.name) continue;
      const id = paneId(scope, address, createdAtMs);
      panes.set(id, {
        ref: { profileId, session, coreId, address, createdAtMs },
        terminal: {
          id, title: terminalDisplayLabel(pane.name) ?? tab.name, status: "idle", foregroundAgent: agent ?? null,
          workspaceTab: { workspaceId: `${scope}/${space.id}`, workspaceName: space.name,
            tabId: `${scope}/${space.id}/${tab.id}`, tabName: tab.name },
        },
      });
    }
  }
  return panes;
}

const EMPTY: ReadonlyMap<string, DiscoveredPane> = new Map();

export function useSignedOutHerdrPanes(profileId: string | undefined, openTabIds: readonly string[]) {
  const [inventory, setInventory] = useState<{ profileId: string; discovery: ReadyDiscovery }>();
  const readOpenIds = useEffectEvent(() => new Set(openTabIds));
  useEffect(() => {
    if (!profileId || /^win/i.test(navigator.platform) || !window.operator?.localTerminalStream) return;
    let active = true;
    let request = 0;
    const refresh = () => {
      const current = ++request;
      void invoke("studio:herdr-discover", {}).then((discovery) => {
        if (!active || current !== request || discovery.status !== "ready") return;
        const openIds = readOpenIds();
        setInventory((previous) => {
          const known = previous?.profileId === profileId ? previous.discovery.sessions : [];
          const sessions = discovery.sessions.map((session) => reconcileSession(profileId, session,
            known.find((entry) => entry.session === session.session), openIds));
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
