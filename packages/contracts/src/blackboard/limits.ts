/**
 * Limits for blackboard views (spec 2797 → View spec, Resource limits).
 * `maxNodes` and `maxViewBytes` match the canvas caps in
 * `packages/gateway/src/canvas/contracts.ts`; the rest are proposals that
 * plan.md → Numbers to confirm measures before release.
 */
export const BLACKBOARD_LIMITS = Object.freeze({
  maxNodes: 500,
  maxDepth: 12,
  maxSources: 40,
  maxViewBytes: 256 * 1024,
  maxTransformRows: 10_000,
  maxTransformSteps: 12,
  maxChildren: 200,
  maxApps: 20,
  maxViewsPerSpace: 200,
  exprMaxSteps: 64,
  /**
   * Wall-clock backstop only. Steps and the row cap bound the work
   * deterministically; a 2 ms cutoff emptied blocks under ordinary load (GC
   * pauses, a busy gateway), so 2 ms is the target the evals measure, not the
   * cutoff.
   */
  exprMaxMillis: 50,
  exprMaxLength: 1024,
  maxTemplateLength: 512,
  maxTemplateSlots: 8,
  maxBindings: 24,
  maxActions: 12,
  maxOverrides: 6,
  maxPatchOps: 200,
});
