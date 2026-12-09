/**
 * `@matrix-os/contracts/agents-mission`: swarm mission control, the block model and capacity
 * (spec 2782 mission-control.md, block-model.md, capacity-and-job-computers.md). Kept on its own
 * subpath so it cannot collide with the inbox/race names in `agents-orchestration`.
 */
export * from "#agents-orchestration/mission/goals";
export * from "#agents-orchestration/mission/fleet";
export * from "#agents-orchestration/mission/permission-rules";
export * from "#agents-orchestration/mission/blocks";
export * from "#agents-orchestration/mission/capacity";

import { z } from "zod/v4";

export const MISSION_ERROR_CODES = [
  "not_found", "forbidden", "not_ruleable", "rule_cap", "move_in_progress", "move_failed", "github_unavailable", "unavailable",
  "insufficient_capacity", "budget_exceeded", "archive_failed", "not_reclaimable", "slot_limit",
] as const;
export const MissionErrorCodeSchema = z.enum(MISSION_ERROR_CODES);
export type MissionErrorCode = z.infer<typeof MissionErrorCodeSchema>;

/** Mission control events on the agents stream (`agents.stream.subscribe({ after })`). */
export const MISSION_EVENT_TYPES = [
  "goal.updated", "goal.pr.updated", "result.queued", "result.delivered", "rule.created", "rule.used", "rule.revoked",
  "move.progress", "node.moved", "fleet.updated", "heavy.queued", "heavy.admitted", "block.upserted", "block.archived", "ref.created", "ref.deleted",
] as const;
export const MissionEventTypeSchema = z.enum(MISSION_EVENT_TYPES);
export * from "#agents-orchestration/mission/report";
