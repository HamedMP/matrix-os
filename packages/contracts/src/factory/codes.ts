/**
 * Stable factory error codes (spec 2730 "Error policy"). Only these codes go on
 * the wire; every surface maps them to the fixed copy below and falls back to
 * a generic line for anything else. Details stay in server logs.
 */
import { z } from "zod/v4";

export const FACTORY_ERROR_COPY = {
  // Requests and access
  invalid_request: "That request was not valid.",
  not_found: "That factory item was not found.",
  forbidden: "You do not have access to this factory.",
  owner_only: "Only the owner can do this.",
  not_a_member: "Only project members can steer this factory.",
  revision_conflict: "This changed since you loaded it. Reload and try again.",
  payload_too_large: "That message is too large.",
  rate_limited: "Too many messages. Try again in a minute.",
  factory_unavailable: "The software factory is not set up on this computer yet.",
  not_primary_computer: "The factory runs on your main computer.",
  internal_error: "Something went wrong in the factory.",
  // Files and versions
  invalid_factory_file: "The factory file is not valid. The last valid version keeps serving.",
  invalid_role_file: "The role file is not valid. The last valid version keeps serving.",
  stage_not_available: "That stage is available in a later phase.",
  version_not_found: "That version does not exist.",
  // Runs and claims
  run_already_active: "This card already has an active run.",
  card_not_eligible: "This card cannot start a run in its current state.",
  max_active_runs: "The factory is at its active run limit; the card is queued.",
  run_not_active: "This run is not active.",
  stage_already_active: "A stage is already running for this run.",
  // Employees and dispatch
  employee_unavailable: "No employee with this role is free right now.",
  employee_busy: "This employee is already working on a stage.",
  dispatch_unreachable: "The employee's computer could not be reached.",
  runner_restarted: "The employee's computer restarted during the stage.",
  stalled: "The agent stopped producing output.",
  harness_unsupported: "This harness is not supported for factory roles yet.",
  full_auto_refused: "Full-auto agents run only on factory computers.",
  // Stage outcomes
  budget_exceeded: "The run passed its budget and was stopped.",
  no_changes: "The agent finished without making any changes.",
  invalid_output: "The agent did not produce a valid result.",
  human_timeout: "Nobody answered in time. Use /retry to continue.",
  review_rounds_exhausted: "Review rounds ran out with findings still open.",
  checks_failed: "The checks kept failing.",
  workflow_change_needs_human: "The change touches GitHub workflow files, which a person must push.",
  pr_limits_exceeded: "The change is larger than the factory's PR limits.",
  invalid_pr_title: "The PR title does not follow the factory's convention.",
  github_unavailable: "GitHub could not be reached.",
  linear_unavailable: "Linear could not be reached.",
  slack_unavailable: "Slack could not be reached.",
  cancelled: "The run was cancelled.",
  // Questions and commands
  already_answered: "This question was already answered.",
  question_expired: "This question expired.",
  unknown_command: "That command is not known.",
  // Relay and envelopes
  envelope_missing: "The delivery was not signed.",
  envelope_invalid: "The delivery signature is not valid.",
  envelope_expired: "The delivery is too old.",
  envelope_replayed: "The delivery was already received.",
  envelope_wrong_target: "The delivery was meant for another computer.",
  message_type_not_allowed: "This computer does not accept that delivery.",
  relay_target_unknown: "The target computer is not known.",
  // Platform
  provisioning_refused: "Factory computers are not available for this account.",
  factory_computer_limit: "You have reached the factory computer limit.",
  factory_not_enabled: "The software factory is not enabled for this account yet.",
  github_repo_unavailable: "The Matrix Factory GitHub app cannot reach that repository.",
  github_repo_taken: "That repository is already connected to another factory.",
  factory_repo_limit: "You have reached the connected repository limit.",
  local_mode_refused: "Local factory employees are only for development.",
  // Identity and linked accounts
  avatar_invalid: "Use a PNG, JPEG or WebP image of at most 512 KB.",
  link_taken: "That account is already linked to another person.",
  link_not_found: "No matching account was found.",
} as const;

export type FactoryErrorCode = keyof typeof FACTORY_ERROR_COPY;
export const FACTORY_ERROR_CODES = Object.keys(FACTORY_ERROR_COPY) as FactoryErrorCode[];
export const FactoryErrorCodeSchema = z.enum(FACTORY_ERROR_CODES as [FactoryErrorCode, ...FactoryErrorCode[]]);

/** Codes a stage failure may retry once, on another employee when possible (spec "Stage engine" 4). */
export const RETRYABLE_FACTORY_CODES: readonly FactoryErrorCode[] = ["dispatch_unreachable", "runner_restarted", "stalled"];

export const FACTORY_GENERIC_ERROR_COPY = "Something went wrong in the factory.";

export function isFactoryErrorCode(value: unknown): value is FactoryErrorCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(FACTORY_ERROR_COPY, value);
}

export function isRetryableFactoryCode(code: FactoryErrorCode): boolean {
  return RETRYABLE_FACTORY_CODES.includes(code);
}

/** Fixed copy for a code; unknown values (including raw provider strings) get the generic line. */
export function factoryErrorCopy(code: unknown): string {
  return isFactoryErrorCode(code) ? FACTORY_ERROR_COPY[code] : FACTORY_GENERIC_ERROR_COPY;
}

/** The wire shape of every factory error response: `{ error: { code } }`, never a message from a provider. */
export const FactoryErrorResponseSchema = z.object({ error: z.object({ code: FactoryErrorCodeSchema }).strict() }).strict();
export type FactoryErrorResponse = z.infer<typeof FactoryErrorResponseSchema>;

export function factoryErrorBody(code: FactoryErrorCode): FactoryErrorResponse {
  return { error: { code } };
}

/** A typed error services throw; one mapper turns it into `{ error: { code } }` with a status. */
export class FactoryError extends Error {
  constructor(readonly code: FactoryErrorCode, readonly status = 400) {
    super(code);
    this.name = "FactoryError";
  }
}
