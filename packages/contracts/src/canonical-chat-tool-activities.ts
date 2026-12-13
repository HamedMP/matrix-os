import { projectChatSubagent, type ChatSubagent } from "#chat-subagent";
import type { CanonicalChatRun, CanonicalChatRunActivity } from "./canonical-chat.js";
import { canonicalChatToolDetail } from "#canonical-chat-tool-details";
import { isSlackRuleActivity } from "#bots/slack-rules";

export type CanonicalToolActivityState = "running" | "completed" | "partial" | "stopped" | "failed";

export interface CanonicalToolActivity {
  subagent?: ChatSubagent;
  id: string;
  /** reasoning | plan | command | file_change | mcp_tool | dynamic_tool | delegation | web_search | image_inspection | phase | tool */
  kind: string;
  state: CanonicalToolActivityState;
  label: string;
  preview?: string;
  previewKind?: "command" | "path" | "text";
  detail?: string;
  /** First event for this step (ISO). With `endedAt` it gives the step's duration (Figma 3b.3 tool rows). */
  startedAt?: string;
  /** Last event once the step settled (completed, failed, cancelled or partial); absent while it runs. */
  endedAt?: string;
}

export function canonicalChatToolActivityState(
  run: CanonicalChatRun,
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | "partial",
): CanonicalToolActivityState {
  if (["matrix_pi", "matrix_bot"].includes(run.driverKind) && ["queued", "running"].includes(status)) {
    if (run.status === "aborted") return "stopped";
    if (run.status === "failed") return "failed";
    if (run.status === "completed") return "partial";
  }
  if (status === "failed") return "failed";
  if (status === "cancelled") return "stopped";
  if (status === "partial") return "partial";
  if (status === "completed") return "completed";
  return "running";
}

function isDuplicateProviderModelStatus(
  run: CanonicalChatRun,
  activity: Extract<CanonicalChatRunActivity, { type: "agent.activity" }>,
): boolean {
  const namespaceSeparator = run.selection.model.indexOf(":");
  const model = namespaceSeparator >= 0 ? run.selection.model.slice(namespaceSeparator + 1) : run.selection.model;
  const expected = `Current model: ${model}`.toLowerCase();
  return activity.kind === "phase"
    && activity.label === "Working"
    && [activity.summary, activity.preview].some((value) => value?.trim().toLowerCase() === expected);
}

/**
 * Merges a run's tool.progress + tool.output + agent.activity entries into
 * one ordered, deduplicated activity list -- mirrors desktop's
 * runPresentation (canonical-chat-presentation.ts) so mobile shows the same
 * range of activity kinds (reasoning, plan, command, file_change, mcp_tool,
 * dynamic_tool, delegation, web_search, image_inspection) and real tool
 * calls in progress, not just "reasoning"/"command" labels.
 */
export function canonicalChatToolActivities(run: CanonicalChatRun, activities: CanonicalChatRunActivity[]): CanonicalToolActivity[] {
  const ordered = activities
    .filter((activity) => activity.runId === run.id).slice(-500)
    .sort((left, right) => (left.sequence ?? 0) - (right.sequence ?? 0));

  const toolProgress = new Map<string, Extract<CanonicalChatRunActivity, { type: "tool.progress" }>>();
  const agentActivities = new Map<string, Extract<CanonicalChatRunActivity, { type: "agent.activity" }>>();
  const toolOutput = new Map<string, string[]>();
  const order: Array<{ type: "tool" | "agent"; id: string }> = [];
  // First event per step (bounded by the 500-activity window above).
  const firstAt = new Map<string, { id: string; occurredAt: string }>();

  for (const activity of ordered) {
    if (activity.type === "tool.progress") {
      if (!toolProgress.has(activity.toolCallId)) { order.push({ type: "tool", id: activity.toolCallId }); firstAt.set(`tool:${activity.toolCallId}`, { id: activity.id, occurredAt: activity.occurredAt }); }
      toolProgress.set(activity.toolCallId, activity);
    } else if (activity.type === "agent.activity") {
      if (isDuplicateProviderModelStatus(run, activity)) continue;
      if (!agentActivities.has(activity.activityId)) { order.push({ type: "agent", id: activity.activityId }); firstAt.set(`agent:${activity.activityId}`, { id: activity.id, occurredAt: activity.occurredAt }); }
      agentActivities.set(activity.activityId, activity);
    } else if (activity.type === "tool.output") {
      // Managed Pi publishes bounded complete snapshots, not append-only chunks.
      const output = run.driverKind === "matrix_pi" || run.driverKind === "matrix_bot" ? [] : toolOutput.get(activity.toolCallId) ?? [];
      output.push(activity.truncated ? `${activity.text}\nOutput was truncated for display.` : activity.text);
      toolOutput.set(activity.toolCallId, output);
    }
  }

  // An end time needs a separate settle event: a step seen only as its completion has no known duration.
  const timing = (key: string, last: { id: string; occurredAt: string }, state: CanonicalToolActivityState) => {
    const first = firstAt.get(key);
    if (!first) return {};
    return { startedAt: first.occurredAt, ...(state !== "running" && last.id !== first.id ? { endedAt: last.occurredAt } : {}) };
  };


  return order.flatMap(({ type, id }): CanonicalToolActivity[] => {
    if (type === "agent") {
      const activity = agentActivities.get(id);
      if (!activity) return [];
      const state = canonicalChatToolActivityState(run, activity.status);
      const compact = isSlackRuleActivity(run.driverKind, activity.label);
      const preview = compact ? undefined : activity.preview ?? activity.summary;
      const detail = compact ? undefined : canonicalChatToolDetail(activity.detail ?? activity.summary, toolOutput.get(activity.activityId), activity.previewKind === "command" ? activity.preview : undefined);
      return [{
        id: activity.activityId,
        kind: compact ? "phase" : activity.kind,
        state,
        label: activity.label,
        // A typed step is one row updated in place: its end is the recorded settle time.
        ...timing(`agent:${id}`, { id: activity.settledAt ? `${activity.id}:settled` : activity.id, occurredAt: activity.settledAt ?? activity.occurredAt }, state),
        ...(activity.subagent ? { subagent: projectChatSubagent(activity.subagent, run.status) } : {}),
        ...(preview ? { preview, previewKind: activity.previewKind ?? "text" } : {}),
        ...(detail ? { detail } : {}),
      }];
    }
    const activity = toolProgress.get(id);
    if (!activity) return [];
    const state = canonicalChatToolActivityState(run, activity.status);
    const compact = isSlackRuleActivity(run.driverKind, activity.label);
    const detail = compact ? undefined : canonicalChatToolDetail(undefined, toolOutput.get(activity.toolCallId));
    return [{
      id: activity.toolCallId,
      kind: compact ? "phase" : "tool",
      state,
      label: activity.label,
      ...timing(`tool:${id}`, activity, state),
      ...(detail ? { detail } : {}),
    }];
  });
}
