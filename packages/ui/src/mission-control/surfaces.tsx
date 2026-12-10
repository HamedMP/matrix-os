import { useSyncExternalStore } from "react";
import { studioRefComputerId } from "@matrix-os/contracts/studio";
import type { AgentsMissionClient } from "@matrix-os/client";
import type { SettingsPageProps } from "../settings/registry.js";
import type { TabSurfaceProps } from "../studio/registry/registries.js";
import { useMissionClient } from "./default-client.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { MissionControlApp } from "./MissionControlApp.js";
import { MissionRunningQueue } from "./MissionRunningPanel.js";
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

/** The program picked on each computer's Agents › Board, shared by the panel and its tab badge; one entry per client, capped. */
const MAX_PICKED = 16;
/** Two subscribers per mounted Board (panel + badge); past the cap the oldest is dropped, so a leak cannot grow the set. */
const MAX_PICK_LISTENERS = 256;
const pickedPrograms = new Map<number, string>();
const pickListeners = new Set<() => void>();

function pickProgram(key: number, programId: string) {
  pickedPrograms.delete(key);
  pickedPrograms.set(key, programId);
  for (const oldest of pickedPrograms.keys()) {
    if (pickedPrograms.size <= MAX_PICKED) break;
    pickedPrograms.delete(oldest);
  }
  for (const listener of pickListeners) listener();
}

function subscribePicked(listener: () => void) {
  pickListeners.add(listener);
  for (const oldest of pickListeners) {
    if (pickListeners.size <= MAX_PICK_LISTENERS) break;
    pickListeners.delete(oldest);
  }
  return () => { pickListeners.delete(listener); };
}

function usePickedProgram(key: number): string | undefined {
  return useSyncExternalStore(subscribePicked, () => pickedPrograms.get(key), () => undefined);
}

/** The `__mission-control__` surface on every host, bound to the tab's computer (the local one in Web Desktop/Canvas windows). */
export function MissionControlSurface(props: Partial<TabSurfaceProps>) {
  const client = useMissionClient((props.tabRef ? studioRefComputerId(props.tabRef) : null) ?? undefined);
  return <MissionControlApp key={keyOf(client)} client={client} />;
}

/**
 * Agents › Board (Figma 90.1): the Board without its own page header or tabs, for the host's Agents page tab.
 * Fleet strip, goal rows, goal/Fleet sheets, Move, New goal and agent pages, bound to `computerId` (default: local).
 */
/** Agents › Board; hosts pass New chat / New terminal for the empty Board (85.13). */
export function MissionBoardPanel({ computerId, onNewChat, onNewTerminal }: { computerId?: string; onNewChat?: () => void; onNewTerminal?: () => void }) {
  const client = useMissionClient(computerId);
  const key = keyOf(client);
  const programId = usePickedProgram(key);
  return <MissionControlApp key={key} client={client} chrome="board" onNewChat={onNewChat} onNewTerminal={onNewTerminal}
    programId={programId} onProgram={(id) => pickProgram(key, id)} />;
}

/** The owner-wide Fleet and heavy-job queue on Agents › Running (85.10). */
export function MissionRunningPanel() {
  const client = useMissionClient();
  return <MissionRunningQueue key={keyOf(client)} client={client} />;
}

/** The Board tab badge: the goal count of the program the Board shows, or null when there is no program or the Board is unavailable. */
export function useMissionBoardCount(computerId?: string): number | null {
  const client = useMissionClient(computerId);
  const key = keyOf(client);
  const programId = usePickedProgram(key);
  const board = useSectionResource((signal) => client.goals.list({ programId }, { signal }), `board-count:${key}:${programId ?? ""}`);
  return board.data?.program?.goalCount ?? null;
}

/** Settings › Permission rules (85.9). */
export function PermissionRulesSettingsPage(_props: SettingsPageProps) {
  const client = useMissionClient();
  return <PermissionRulesPage key={keyOf(client)} client={client} />;
}
