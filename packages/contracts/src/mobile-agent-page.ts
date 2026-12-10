import { z } from "zod/v4";

/**
 * M17.6 agent page on a phone (`3339:224371`) and M17.7 @-mention picker
 * (`3339:224539`), shared by Native and Web Mobile.
 *
 * swarm-stub: mirrors WS-4's `AgentPageSchema`, `AgentBlockSchema` and
 * `MentionTargetSchema` (`@matrix-os/contracts/agents-mission`, draft #4264;
 * `agents.pages.{get,send}`, `agents.refs.search`). Blocks are read one by one so
 * a kind the phone does not know yet is skipped, not fatal. Replace with the
 * producer's schemas when they land (D23).
 */
const Id = z.string().min(1).max(128);
const AgentRef = z.object({ lineageId: Id, label: z.string().max(80), harness: z.string().max(32).nullable() });
const base = { id: z.string().max(80), position: z.string().max(64), revision: z.number().int().nonnegative(), createdAt: z.string().max(40) };

const MobileBlockSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("message"), author: z.enum(["user", "agent", "envelope"]), from: AgentRef.nullable(), relation: z.enum(["parent", "child"]).nullable(), headline: z.string().max(160).nullable(), text: z.string().max(16_384) }),
  z.object({ ...base, kind: z.literal("tool_call"), name: z.string().max(80), verb: z.string().max(24), summary: z.string().max(500), meta: z.string().max(80).nullable(), state: z.enum(["running", "done", "failed"]) }),
  z.object({ ...base, kind: z.literal("child_agent"), child: AgentRef, state: z.enum(["working", "blocked", "finished_unread", "failed", "done"]), computerName: z.string().max(64).nullable(), summary: z.string().max(500).nullable() }),
  z.object({ ...base, kind: z.literal("result"), resultKind: z.enum(["summary", "pr", "test_run", "file", "decision", "diff"]), title: z.string().max(160), body: z.string().max(4_000) }),
  z.object({ ...base, kind: z.literal("approval"), approvalId: Id, title: z.string().max(160), state: z.enum(["pending", "approved", "denied", "expired"]) }),
  z.object({ ...base, kind: z.literal("note"), text: z.string().max(4_000) }),
  z.object({ ...base, kind: z.literal("marker"), text: z.string().max(200) }),
]);
type MobileBlock = z.infer<typeof MobileBlockSchema>;

export const MobileAgentPageSchema = z.object({
  agent: AgentRef,
  computerName: z.string().max(64).nullable(),
  location: z.string().max(200).nullable(),
  parent: AgentRef.nullable(),
  breadcrumbs: z.array(AgentRef).max(16),
  blocks: z.array(z.unknown()).max(200),
  nextCursor: z.string().max(256).nullable(),
  catchingUp: z.boolean(),
});
export type MobileAgentPage = z.infer<typeof MobileAgentPageSchema>;

export function agentPageHeader(page: MobileAgentPage) {
  return {
    back: page.parent?.label ?? "Needs you",
    title: page.agent.label,
    subtitle: [page.agent.harness, page.computerName, page.location].filter(Boolean).join(" · "),
    breadcrumbs: [...page.breadcrumbs.map((crumb) => crumb.label), page.agent.label].join(" › "),
  };
}

const RESULT_KIND: Record<Extract<MobileBlock, { kind: "result" }>["resultKind"], string> = {
  summary: "Summary", pr: "Pull request", test_run: "Test run", file: "File", decision: "Decision", diff: "Diff",
};

export type AgentPageRow =
  | { id: string; type: "envelope"; headline: string; text: string }
  | { id: string; type: "message"; author: "user" | "agent"; text: string }
  | { id: string; type: "event"; text: string; meta: string | null; state: "running" | "done" | "failed" }
  | { id: string; type: "child"; lineageId: string; label: string; detail: string; summary: string | null; state: "working" | "blocked" | "finished_unread" | "failed" | "done" }
  | { id: string; type: "result"; kind: string; title: string; body: string; blockId: string }
  | { id: string; type: "approval"; title: string; state: "pending" | "approved" | "denied" | "expired" }
  | { id: string; type: "note"; text: string };

function rowOf(block: MobileBlock): AgentPageRow {
  switch (block.kind) {
    case "message":
      return block.author === "envelope"
        ? { id: block.id, type: "envelope", headline: [`From ${block.from?.label ?? "another agent"}`, block.headline].filter(Boolean).join(" · "), text: block.text }
        : { id: block.id, type: "message", author: block.author, text: block.text };
    case "tool_call": return { id: block.id, type: "event", text: `${block.verb} ${block.summary}`, meta: block.meta, state: block.state };
    case "child_agent": return { id: block.id, type: "child", lineageId: block.child.lineageId, label: block.child.label, detail: [block.child.harness, block.computerName].filter(Boolean).join(" · "), summary: block.summary, state: block.state };
    case "result": return { id: block.id, type: "result", kind: RESULT_KIND[block.resultKind], title: block.title, body: block.body, blockId: block.id };
    case "approval": return { id: block.id, type: "approval", title: block.title, state: block.state };
    case "note": return { id: block.id, type: "note", text: block.text };
    case "marker": return { id: block.id, type: "note", text: block.text };
  }
}

/** The page's blocks as rows; a kind the phone does not know yet is skipped. */
export function agentPageRows(page: MobileAgentPage): AgentPageRow[] {
  return page.blocks.flatMap((raw) => {
    const parsed = MobileBlockSchema.safeParse(raw);
    return parsed.success ? [rowOf(parsed.data)] : [];
  });
}

export const MobileMentionTargetSchema = z.object({
  kind: z.enum(["agent", "result", "brain_note", "file"]),
  lineageId: Id,
  blockId: z.string().max(80).nullable(),
  label: z.string().max(120),
  detail: z.string().max(120),
  archived: z.boolean(),
});
export type MobileMentionTarget = z.infer<typeof MobileMentionTargetSchema>;

/** Mentions inject at most 8 KiB, and only the owner's own content (BM-4). */
export const MENTION_PICKER_FOOTER = "Up to 8 KB · owner only";

export function mentionRow(target: MobileMentionTarget) {
  return { label: target.label, detail: target.detail, insert: `@${target.label}` };
}

/** `agents.pages.send` input. */
export function pageSendRequest(lineageId: string, text: string, refs: readonly MobileMentionTarget[], clientRequestId: string) {
  return { lineageId, text, refs: refs.map((target) => ({ lineageId: target.lineageId, blockId: target.blockId })), clientRequestId };
}

/** `agents.refs.search` response. */
export const MobileMentionSearchSchema = z.object({ targets: z.array(MobileMentionTargetSchema).max(30) });
