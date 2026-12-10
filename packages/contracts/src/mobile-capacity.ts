import { z } from "zod/v4";

/**
 * M17.9 reclaim memory and a job-computer suggestion on Needs you (`3372:297789`),
 * shared by Native and Web Mobile.
 *
 * swarm-stub: mirrors WS-4's `CapacityOverviewSchema`, `ReclaimProposalSchema`,
 * `PlacementPlanSchema` and `JobComputerQuoteSchema` (`@matrix-os/contracts/agents-mission`,
 * draft #4264; `agents.capacity.{get,reclaim,quoteJobComputer,createJobComputer}`),
 * read leniently. Replace with the producer's when they land (D23).
 */
const Id = z.string().min(1).max(128);

const ReclaimItem = z.object({ id: Id, kind: z.string().max(40), label: z.string().max(160), bytes: z.number().int().nonnegative(), undo: z.string().max(60) });
export const MobileReclaimProposalSchema = z.object({
  id: Id,
  computerId: z.string().min(1).max(128),
  computerName: z.string().max(64),
  pressure: z.enum(["warn", "critical"]),
  signal: z.string().max(160),
  items: z.array(ReclaimItem).max(50),
  neverTouched: z.array(z.string().max(80)).max(12),
  state: z.enum(["proposed", "approved", "dismissed", "done", "undone"]),
  revision: z.number().int().nonnegative(),
});
export type MobileReclaimProposal = z.infer<typeof MobileReclaimProposalSchema>;

const CapacityOption = z.object({ id: Id, kind: z.enum(["job_computer", "wait", "resize"]), title: z.string().max(80), detail: z.string().max(120), recommended: z.boolean() });
const Plan = z.object({
  goalId: Id,
  goalLabel: z.string().max(80),
  suggestion: z.object({ jobLabel: z.string().max(80), title: z.string().max(120), budgetLeftMinor: z.number().int().nonnegative(), budgetMinor: z.number().int().nonnegative(), options: z.array(CapacityOption).max(4) }).nullable(),
});

export const MobileCapacitySchema = z.object({
  reclaim: z.array(MobileReclaimProposalSchema).max(64),
  jobComputers: z.array(z.unknown()).max(32),
  pausedComputerIds: z.array(z.string().max(128)).max(64),
  plan: Plan.nullable(),
});
export type MobileCapacity = z.infer<typeof MobileCapacitySchema>;

export const MobileJobComputerQuoteSchema = z.object({ quoteId: Id, goalId: Id, jobLabel: z.string().max(80), estimateMinor: z.number().int().nonnegative(), expiresAt: z.string().max(40) });
export type MobileJobComputerQuote = z.infer<typeof MobileJobComputerQuoteSchema>;

/** "6.2 GB", "1 GB". */
function gigabytes(bytes: number): string {
  const gb = Math.round((bytes / 1024 ** 3) * 10) / 10;
  return `${Number.isInteger(gb) ? gb.toFixed(0) : gb.toFixed(1)} GB`;
}

/** The cards on top of Needs you: the most pressing open reclaim proposal, and the job-computer suggestion. */
export function capacityCards(capacity: MobileCapacity) {
  const open = capacity.reclaim
    .filter((proposal) => proposal.state === "proposed" && proposal.items.length > 0)
    .sort((a, b) => (a.pressure === b.pressure ? 0 : a.pressure === "critical" ? -1 : 1))[0];
  const total = open ? open.items.reduce((sum, item) => sum + item.bytes, 0) : 0;
  const suggestion = capacity.plan?.suggestion ?? null;
  const job = suggestion?.options.find((option) => option.kind === "job_computer") ?? null;
  return {
    reclaim: open ? {
      proposalId: open.id,
      title: `Memory pressure · ${open.computerName}`,
      detail: `Reclaim ${gigabytes(total)} (${open.items.length} idle ${open.items.length === 1 ? "item" : "items"}) · active work untouched.`,
      button: `Reclaim ${gigabytes(total)}`,
      items: open.items.map((item) => ({ id: item.id, label: item.label, size: gigabytes(item.bytes), undo: item.undo })),
    } : null,
    job: capacity.plan && suggestion && job ? { goalId: capacity.plan.goalId, jobLabel: suggestion.jobLabel, title: suggestion.title, detail: job.detail } : null,
  };
}

/** `agents.capacity.reclaim` input: every item, or the ones the owner chose. */
export function reclaimRequestFor(proposal: MobileReclaimProposal, itemIds: readonly string[] | null) {
  return { proposalId: proposal.id, itemIds: itemIds ? [...itemIds] : proposal.items.map((item) => item.id), baseRevision: proposal.revision };
}
