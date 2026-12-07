import { createHash } from "node:crypto";
import { z } from "zod/v4";
import { AgentThreadEventSchema, type AgentThreadEvent } from "@matrix-os/contracts";
import { AiTokenUsageSchema, type AiTokenUsage } from "../ai-analytics.js";
import { codexCommandPreview } from "./codex-command-preview.mjs";

/**
 * Pure normalizer from agy's ACP `session/update` payloads to canonical
 * thread events. Tool activity uses Matrix-authored labels chosen by ACP
 * tool `kind`; agy's titles, arguments, outputs, and error text never become
 * client events. The one exception is a command line, shown only through the
 * Codex command-preview policy (bounded, credential-free, single line) so the
 * owner can see what an approval would run. Thoughts are not shown.
 */
const MAX_TEXT_CHARS = 24_000;
const MAX_EVENT_TEXT_CHARS = 3_500;
const MAX_MESSAGES = 256;
const MAX_TRACKED_TOOLS = 512;

type ToolLabel = { label: string; kind: "dynamic_tool" | "file_change" | "command" | "web_search" | "reasoning" };
const TOOL_LABELS: Record<string, ToolLabel> = {
  read: { label: "Read file", kind: "dynamic_tool" },
  search: { label: "Search files", kind: "dynamic_tool" },
  edit: { label: "Edit file", kind: "file_change" },
  delete: { label: "Delete file", kind: "file_change" },
  move: { label: "Move file", kind: "file_change" },
  execute: { label: "Run command", kind: "command" },
  fetch: { label: "Read web page", kind: "web_search" },
  think: { label: "Think", kind: "reasoning" },
};
const WORKING: ToolLabel = { label: "Working", kind: "dynamic_tool" };
const WRITE_KINDS = new Set(["edit", "delete", "move"]);

export const ANTIGRAVITY_COMMAND_REFUSED_NOTICE =
  "Antigravity asked to run a command, but Matrix could not ask for your approval here, so it was refused.";
export const ANTIGRAVITY_WRITE_REFUSED_NOTICE =
  "Antigravity tried to change files. Antigravity Chat is read-only, so your files are unchanged.";

const MessageChunkSchema = z.looseObject({
  sessionUpdate: z.literal("agent_message_chunk"),
  content: z.looseObject({ type: z.string().max(32), text: z.string().optional() }),
});
const ToolSchema = z.looseObject({
  sessionUpdate: z.enum(["tool_call", "tool_call_update"]),
  toolCallId: z.string().min(1).max(256),
  kind: z.string().max(64).optional(),
  status: z.enum(["pending", "in_progress", "completed", "failed"]).optional(),
  rawInput: z.looseObject({ CommandLine: z.string().optional() }).optional(),
});
const PromptUsageSchema = z.looseObject({
  inputTokens: z.number(), outputTokens: z.number(),
  cachedReadTokens: z.number().optional(), thoughtTokens: z.number().optional(),
});

export function antigravityTokenUsage(value: unknown): AiTokenUsage | undefined {
  const usage = PromptUsageSchema.safeParse(value);
  if (!usage.success) return undefined;
  const parsed = AiTokenUsageSchema.safeParse({
    inputTokens: usage.data.inputTokens, outputTokens: usage.data.outputTokens,
    ...(usage.data.cachedReadTokens === undefined ? {} : { cachedInputTokens: usage.data.cachedReadTokens }),
    ...(usage.data.thoughtTokens === undefined ? {} : { reasoningOutputTokens: usage.data.thoughtTokens }),
  });
  return parsed.success ? parsed.data : undefined;
}

export interface AntigravityNormalizedUpdate { events: AgentThreadEvent[]; truncated?: boolean }

export function createAntigravityAcpNormalizer(options: {
  threadId: string;
  /** Run-unique scope (thread or turn id) that keeps message and tool ids distinct across turns. */
  scope: string;
  now: () => Date;
  nextEventId: () => string;
}) {
  const scopeKey = createHash("sha256").update(options.scope).digest("hex").slice(0, 16);
  const base = () => ({ eventId: options.nextEventId(), threadId: options.threadId, occurredAt: options.now().toISOString() });
  let messageIndex = 0;
  let open: { id: string; chars: number } | undefined;
  const tools = new Map<string, { id: string; kind?: string; completed: boolean }>();
  const notices = new Set<string>();

  function closeMessage(): AgentThreadEvent[] {
    if (!open) return [];
    const completed = open.chars > 0
      ? [AgentThreadEventSchema.parse({ ...base(), type: "assistant.text.completed", messageId: open.id })] : [];
    open = undefined;
    return completed;
  }

  function text(update: unknown): AntigravityNormalizedUpdate {
    const parsed = MessageChunkSchema.safeParse(update);
    if (!parsed.success || parsed.data.content.type !== "text" || !parsed.data.content.text) return { events: [] };
    if (!open) {
      if (messageIndex >= MAX_MESSAGES) return { events: [], truncated: true };
      open = { id: `msg_agy_${scopeKey}_${messageIndex++}`, chars: 0 };
    }
    const delta = parsed.data.content.text;
    const bounded = delta.slice(0, Math.max(0, MAX_TEXT_CHARS - open.chars));
    open.chars += bounded.length;
    const events: AgentThreadEvent[] = [];
    for (let index = 0; index < bounded.length; index += MAX_EVENT_TEXT_CHARS) {
      events.push(AgentThreadEventSchema.parse({ ...base(), type: "assistant.text.delta", messageId: open.id,
        delta: bounded.slice(index, index + MAX_EVENT_TEXT_CHARS) }));
    }
    return { events, ...(bounded.length < delta.length ? { truncated: true } : {}) };
  }

  function notice(textValue: string): AgentThreadEvent[] {
    if (notices.has(textValue)) return [];
    notices.add(textValue);
    const messageId = `msg_agy_notice_${scopeKey}_${notices.size}`;
    return [
      ...closeMessage(),
      AgentThreadEventSchema.parse({ ...base(), type: "assistant.text.delta", messageId, delta: textValue }),
      AgentThreadEventSchema.parse({ ...base(), type: "assistant.text.completed", messageId }),
    ];
  }

  function tool(update: unknown): AntigravityNormalizedUpdate {
    const parsed = ToolSchema.safeParse(update);
    if (!parsed.success) return { events: [] };
    const { toolCallId, status } = parsed.data;
    const events: AgentThreadEvent[] = [];
    let tracked = tools.get(toolCallId);
    if (!tracked) {
      if (tools.size >= MAX_TRACKED_TOOLS) return { events: [], truncated: true };
      tracked = { id: `tool_agy_${scopeKey}_${tools.size}`, ...(parsed.data.kind ? { kind: parsed.data.kind } : {}), completed: false };
      tools.set(toolCallId, tracked);
      const label = (tracked.kind && Object.hasOwn(TOOL_LABELS, tracked.kind) ? TOOL_LABELS[tracked.kind] : undefined) ?? WORKING;
      const { preview, previewKind } = tracked.kind === "execute" ? codexCommandPreview(parsed.data.rawInput?.CommandLine, tracked.id) : {};
      const started = { ...base(), type: "tool.started", toolCallId: tracked.id, displayName: label.label, kind: label.kind };
      // The command filter and the contract differ (e.g. `./tmp/` paths): show the
      // tool without a preview the contract refuses instead of throwing.
      const withPreview = preview && previewKind ? AgentThreadEventSchema.safeParse({ ...started, preview, previewKind }) : undefined;
      events.push(...closeMessage(), withPreview?.success ? withPreview.data : AgentThreadEventSchema.parse(started));
    }
    tracked.kind ??= parsed.data.kind;
    if ((status === "completed" || status === "failed") && !tracked.completed) {
      tracked.completed = true;
      events.push(AgentThreadEventSchema.parse({ ...base(), type: "tool.completed", toolCallId: tracked.id,
        outcome: status === "completed" ? "success" : "failed" }));
      // The workspace is mounted read-only, so a failed write is the sandbox refusing it.
      if (status === "failed" && tracked.kind && WRITE_KINDS.has(tracked.kind)) events.push(...notice(ANTIGRAVITY_WRITE_REFUSED_NOTICE));
    }
    return { events };
  }

  return {
    push(update: { sessionUpdate: string }): AntigravityNormalizedUpdate {
      if (update.sessionUpdate === "agent_message_chunk") return text(update);
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") return tool(update);
      // Thoughts, plans, usage, titles, commands, modes, and future kinds are not shown.
      return { events: [] };
    },
    /** A refused permission becomes one visible, Matrix-authored notice per turn and kind. */
    refused(kind: string | undefined): AgentThreadEvent[] {
      return notice(kind && WRITE_KINDS.has(kind) ? ANTIGRAVITY_WRITE_REFUSED_NOTICE : ANTIGRAVITY_COMMAND_REFUSED_NOTICE);
    },
    notice,
    finish(): AgentThreadEvent[] {
      return closeMessage();
    },
  };
}
