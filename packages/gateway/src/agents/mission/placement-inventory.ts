import type { FleetComputer } from "@matrix-os/contracts/agents-mission";
import type { PermittedPlacement } from "@matrix-os/contracts/mission-placements";
import type { RequestPrincipal } from "../../request-principal.js";
import type { OperationContext } from "../../public-api/operation-handlers.js";
import { AgentsError } from "../errors.js";
import type { FleetSource } from "./board-service.js";

/** "local" is an admitted owner session whose inventory is unavailable. An empty inventory is authoritative. */
export type BoardPlacements = readonly PermittedPlacement[] | "local";

export async function readBoardPlacements(principal: RequestPrincipal,
  context: OperationContext, development: boolean): Promise<BoardPlacements> {
  const inventory = await context.readPermittedPlacements?.();
  if (inventory?.status === "ok") return inventory.rows;
  if (inventory?.status === "denied") throw new AgentsError("forbidden");
  const ownerSession = principal.source === "jwt" || principal.source === "platform-verified";
  const fixtureOwner = development && (principal.source === "configured-container" || principal.source === "dev-default");
  if (context.caller.kind === "owner" && (ownerSession || fixtureOwner)) return "local";
  throw new AgentsError("unavailable");
}

export async function boardComputers(ownerId: string, fleet: FleetSource, placements?: BoardPlacements): Promise<FleetComputer[]> {
  if (placements === undefined) return fleet.computers(ownerId);
  if (placements !== "local" && placements.length === 0) return [];
  const local = fleet.local;
  const samples = await fleet.computers(ownerId);
  if (placements === "local") {
    const sample = local && samples.find(row => row.computerId === local.computerId);
    if (!local || !sample) throw new AgentsError("unavailable");
    return [{ ...sample, computerId: local.runtimeSlot }];
  }
  const bySlot = new Map(samples.map(row => [local?.computerId === row.computerId ? local.runtimeSlot : row.computerId, row]));
  return placements.map(({ runtimeSlot, label, availability }) => {
    const sample = availability === "available" ? bySlot.get(runtimeSlot) : undefined;
    return {
      computerId: runtimeSlot, name: label, state: sample?.state ?? (availability === "available" ? "ok" : "offline"),
      cpuPct: sample?.cpuPct ?? null, ramPct: sample?.ramPct ?? null, lastSeenAt: sample?.lastSeenAt ?? null,
      queuedCount: sample?.queuedCount ?? 0, saturatedSince: sample?.saturatedSince ?? null,
    };
  });
}
