/** Store rows → wire DTOs from `@matrix-os/contracts/factory` (routes and Control Tower read these). */
import type {
  FactoryEmployee, FactoryErrorCode, FactoryHarness, FactoryQuestion, FactoryRun, FactoryRunEvent, FactoryStageRun,
  FactoryThread, FactoryThreadMessage, StageKind, ThreadChannel, UsageTotals,
} from "@matrix-os/contracts/factory";
import { num } from "./base.js";
import type { EmployeeRoleRow, EmployeeRow } from "./employees-store.js";
import type { RunEventRow, RunRow } from "./runs-store.js";
import type { StageRunRow } from "./stages-store.js";
import type { MessageRow, QuestionRow, ThreadRow } from "./threads-store.js";

const iso = (value: Date | string | null | undefined): string | null => (value ? new Date(value).toISOString() : null);

function usageOf(row: Pick<RunRow, "input_tokens" | "output_tokens" | "cache_read_tokens" | "cache_write_tokens" | "cost_usd" | "cost_basis">): UsageTotals {
  return {
    inputTokens: num(row.input_tokens), outputTokens: num(row.output_tokens), cacheReadTokens: num(row.cache_read_tokens),
    cacheWriteTokens: num(row.cache_write_tokens), costUsd: num(row.cost_usd), costBasis: row.cost_basis as UsageTotals["costBasis"],
  };
}

export function toFactoryRun(row: RunRow): FactoryRun {
  return {
    id: row.id, taskId: row.task_id, taskKey: row.task_key, title: row.title, factoryId: row.factory_id,
    factoryVersion: row.factory_version, source: row.source as FactoryRun["source"], status: row.status as FactoryRun["status"],
    currentStage: row.current_stage, currentStageKind: row.current_stage_kind as FactoryRun["currentStageKind"], failureCode: row.failure_code as FactoryErrorCode | null, branch: row.branch,
    prNumber: row.pr_number, prUrl: row.pr_url, prState: row.pr_state as FactoryRun["prState"], outcome: row.outcome as FactoryRun["outcome"],
    usage: usageOf(row), interventions: num(row.interventions), createdAt: iso(row.created_at)!, startedAt: iso(row.started_at),
    prOpenedAt: iso(row.pr_opened_at), finishedAt: iso(row.finished_at), mergedAt: iso(row.merged_at), revision: num(row.revision),
  };
}

export function toFactoryStageRun(row: StageRunRow): FactoryStageRun {
  return {
    id: row.id, runId: row.run_id, stageId: row.stage_id, stageKind: row.stage_kind as StageKind | null, kind: row.kind as FactoryStageRun["kind"],
    attempt: row.attempt, employeeId: row.employee_id, roleId: row.role_id, roleVersion: row.role_version,
    harness: row.harness as FactoryHarness | null, model: row.model, accessSource: row.access_source as FactoryStageRun["accessSource"],
    status: row.status as FactoryStageRun["status"], failureCode: row.failure_code as FactoryErrorCode | null, usage: usageOf(row),
    startedAt: iso(row.started_at), finishedAt: iso(row.finished_at),
  };
}

export function toFactoryEmployee(row: EmployeeRow, roles: readonly EmployeeRoleRow[], currentStageRunId: string | null = null): FactoryEmployee {
  return {
    id: row.id, name: row.name, runtimeSlot: row.runtime_slot, local: row.local, accessSource: row.access_source as FactoryEmployee["accessSource"],
    status: row.status as FactoryEmployee["status"], statusDetail: row.status_detail,
    roles: roles.filter((role) => role.employee_id === row.id).map((role) => ({ roleId: role.role_id, roleVersion: role.role_version })),
    currentStageRunId, lastSeenAt: iso(row.last_seen_at), createdAt: iso(row.created_at)!, retiredAt: iso(row.retired_at), revision: num(row.revision),
    title: row.title, bio: row.bio, signatureStyle: (row.signature_style ?? "name_role") as FactoryEmployee["signatureStyle"],
    avatar: row.avatar_type && row.avatar_etag
      ? { kind: "uploaded", etag: row.avatar_etag, slackReady: Boolean(row.avatar_public_url) }
      : { kind: "generated" },
  };
}

export function toFactoryRunEvent(row: RunEventRow): FactoryRunEvent {
  return { runId: row.run_id, seq: row.seq, stageRunId: row.stage_run_id, type: row.type, at: iso(row.at)!, data: row.data };
}

export function toFactoryThread(row: ThreadRow): FactoryThread {
  const channels: ThreadChannel[] = ["control_tower"];
  if (row.chat_id) channels.unshift("chat");
  if (row.slack_thread_ts) channels.push("slack");
  if (row.linear_session_id || row.linear_issue_id) channels.push("linear");
  return {
    id: row.id, kind: row.kind as FactoryThread["kind"], runId: row.run_id, employeeId: row.employee_id, chatId: row.chat_id, channels,
    createdAt: iso(row.created_at)!,
  };
}

export function toFactoryThreadMessage(row: MessageRow): FactoryThreadMessage {
  return {
    id: row.id, threadId: row.thread_id, seq: row.seq, author: row.author, authorName: row.author_name, member: row.member,
    channel: row.channel as ThreadChannel, body: row.body, command: row.command as FactoryThreadMessage["command"],
    questionId: row.question_id, agentDelivery: row.agent_delivery as FactoryThreadMessage["agentDelivery"],
    deliveries: row.deliveries as FactoryThreadMessage["deliveries"], createdAt: iso(row.created_at)!,
  };
}

export function toFactoryQuestion(row: QuestionRow): FactoryQuestion {
  return {
    id: row.id, runId: row.run_id, stageRunId: row.stage_run_id, kind: row.kind as FactoryQuestion["kind"], prompt: row.prompt,
    options: row.options, status: row.status as FactoryQuestion["status"], answer: row.answer,
    answeredVia: row.answered_via as ThreadChannel | null, answeredBy: row.answered_by, createdAt: iso(row.created_at)!,
    answeredAt: iso(row.answered_at), revision: num(row.revision),
  };
}
