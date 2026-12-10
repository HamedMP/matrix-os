import { z } from 'zod/v4';
import { MatrixComputerRuntimeSlotSchema } from '#contract-primitives';

export const PLACEMENT_PATH = '/internal/mission/placements';
export const PLACEMENT_TICKET_HEADER = 'x-matrix-placement-ticket';
export const MAX_PLACEMENTS = 64;
const placementOperations = ['agents.fleet.get', 'agents.goals.create', 'agents.goals.list', 'agents.goals.get'];
export const placementOperation = (name: string) => placementOperations.includes(name);
export const PlacementRowsSchema = z.array(z.strictObject({
  runtimeSlot: MatrixComputerRuntimeSlotSchema, label: z.string().min(1).max(64),
  availability: z.enum(['available', 'starting', 'unavailable']),
})).max(MAX_PLACEMENTS).refine(rows => new Set(rows.map(row => row.runtimeSlot)).size === rows.length);
export const PlacementReplySchema = z.strictObject({ ownerId: z.string().min(1).max(256), rows: PlacementRowsSchema });
export type PermittedPlacement = z.infer<typeof PlacementRowsSchema>[number];
export type PlacementInventory = { status: 'ok'; rows: readonly PermittedPlacement[] } | { status: 'denied' } | { status: 'unavailable' };
export type ReadPermittedPlacements = () => Promise<PlacementInventory>;
