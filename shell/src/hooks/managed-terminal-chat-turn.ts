import {
  TerminalRefSchema, canonicalChatFileScope,
  type CanonicalChatDetailResponse, type CanonicalChatExecutionRootRef, type CanonicalChatResourceReference,
} from "@matrix-os/contracts";
import { TERMINAL_CONTROL_MCP_SERVER_NAME } from "@matrix-os/contracts/herdr-terminals";
import { isManagedTerminalRef } from "@matrix-os/contracts/managed-terminal-control";
import { herdrControlParts } from "@matrix-os/ui/herdr-sessions";
import type { ChatSubmitOptions } from "./useChatState";

export type ManagedTerminalChatScope = { chatId: string; projectId: string; worktreeId: string };
export type ManagedTerminalChatSelection = ManagedTerminalChatScope & {
  target: CanonicalChatResourceReference;
  /** Keep unchanged attachments on their original upload keys when reselecting after rejection. */
  attachmentRequestId?: string;
};

type WorktreeRoot = Extract<CanonicalChatExecutionRootRef, { kind: "worktree" }>;

/** Continuity for private Web Chat commands. File views still reflect the actual run's root. */
export function webChatWorktreeRoot(detail: CanonicalChatDetailResponse | null): WorktreeRoot | undefined {
  if (!detail) return undefined;
  const { chat, activeRun } = detail.record;
  if (activeRun || chat.ownerScope.type !== "personal" || chat.lifecycle !== "active"
    || (chat.collaboration && chat.collaboration.mode !== "private")) return undefined;
  const scope = canonicalChatFileScope(detail);
  if (scope.kind !== "project") return undefined;
  const { projectId, worktreeId } = scope;
  if (worktreeId) return { kind: "worktree", projectId, worktreeId };

  // Legacy discovery turns could fall back to the primary checkout. Only skip proven
  // inventory runs. Stop at an unknown root, a different project, or an ordinary run.
  for (const run of detail.runs.toReversed()) {
    const root = run.executionRoot;
    if (run.chatId !== chat.id || !root || root.kind === "bot_workspace" || root.projectId !== projectId) return undefined;
    if (root.kind === "worktree") return root;
    if (run.status !== "completed" || run.driverKind !== "codex" || !isTerminalDiscoveryRun(detail, run.id)) return undefined;
  }
  return undefined;
}

function isTerminalDiscoveryRun(detail: CanonicalChatDetailResponse, runId: string): boolean {
  const activities = detail.activities.filter(activity => activity.runId === runId);
  const first = activities[0];
  const last = activities.at(-1);
  // Detail can omit older activity rows. Do not infer that an incomplete run was read-only.
  if (first?.type !== "run.status" || first.status !== "running"
    || last?.type !== "run.status" || last.status !== "completed"
    || activities.some((activity, index) => activity.sequence !== index + 1)) return false;
  const tools = activities.filter(activity => activity.type === "tool.progress");
  const readOnlyTools = ["terminal_discover", "terminal_inspect", "terminal_recommend"];
  if (!tools.length || tools.some(tool =>
    !readOnlyTools.some(name => tool.label === `Use ${TERMINAL_CONTROL_MCP_SERVER_NAME}.${name}`)
  )) return false;

  const toolIds = new Set(tools.filter(tool => tool.status === "completed").map(tool => tool.toolCallId));
  if (tools.some(tool => !toolIds.has(tool.toolCallId))) return false;
  return activities.every(activity => activity.chatId === detail.record.chat.id && (
    activity.type === "run.status" || activity.type === "turn.status" || activity.type === "assistant.delta"
    || activity.type === "tool.progress" || (activity.type === "tool.output" && toolIds.has(activity.toolCallId))
  ));
}

export function managedTerminalChatTurn(
  options: ChatSubmitOptions,
  detail: CanonicalChatDetailResponse | null,
  chatId: string | undefined,
) {
  const selection = options.managedTerminalControl;
  if (!selection || !detail || !chatId || selection.chatId !== chatId || detail.record.chat.id !== chatId) return null;
  if (detail.record.activeRun || options.interactionMode !== "default" || options.permissionMode !== "full_access"
    || options.projectSkillProjectId || options.resources?.some(resource => resource.kind === "terminal_session")) return null;

  const root = webChatWorktreeRoot(detail);
  if (!root || root.projectId !== selection.projectId || root.worktreeId !== selection.worktreeId) return null;
  const { target } = selection;
  const [workspaceId, tabId, ...rest] = target.id.split(":");
  const parsed = TerminalRefSchema.safeParse({ workspaceId, tabId });
  if (target.kind !== "terminal_session" || !target.revision || !/^[a-f0-9]{64}$/.test(target.revision)
    || rest.length || !parsed.success || !isManagedTerminalRef(parsed.data)) return null;
  return {
    parts: herdrControlParts(target),
    executionRoot: root,
  };
}
