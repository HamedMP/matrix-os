import { z } from "zod";
import type { ProviderSession } from "../provider/ProviderAdapter.ts";

const Change = z.object({
  path: z.string(),
  kind: z.object({ type: z.string(), move_path: z.string().nullish() }),
  diff: z.string(),
});
const Item = z.object({
  type: z.string(),
  id: z.string(),
  text: z.string().optional(),
  summary: z.string().array().optional(),
  command: z.string().optional(),
  tool: z.string().optional(),
  changes: Change.array().optional(),
  aggregatedOutput: z.string().nullish(),
  result: z.unknown().optional(),
  arguments: z.unknown().optional(),
  status: z.string().optional(),
});
const Command = z.object({
  command: z.string().nullish(),
  cwd: z.string().nullish(),
  networkApprovalContext: z.object({ protocol: z.string(), host: z.string() }).nullish(),
});
const Approval = z.object({
  threadId: z.string(),
  turnId: z.string(),
  itemId: z.string(),
  grantRoot: z.string().nullish(),
  permissions: z.unknown().optional(),
});

function codexCommandApprovalPrompt(input: z.infer<typeof Command>) {
  const network = input.networkApprovalContext;
  return [
    ...(input.command?.trim() ? [input.command] : []),
    ...(input.cwd?.trim() ? [`cwd ${input.cwd}`] : []),
    ...(network ? [`network ${network.protocol} ${network.host}`] : []),
  ].join("\n");
}

function codexFileChangeApprovalPrompt(changes: z.infer<typeof Change>[], grantRoot?: string | null) {
  const described = changes
    .toSorted((a, b) => a.path.localeCompare(b.path))
    .map(({ path, kind: change }) => {
      const movePath = change.type === "update" ? change.move_path : undefined;
      return movePath ? `${change.type} ${path} -> ${movePath}` : `${change.type} ${path}`;
    });
  return [...described, ...(grantRoot?.trim() ? [`write ${grantRoot}`] : [])].join("\n");
}

export function codexItems(input: ProviderSession) {
  const changes = new Map<string, z.infer<typeof Change>[]>();
  function item(raw: unknown, completed: boolean) {
    const value = Item.parse(raw);
    const { type, id } = value;
    if (type === "userMessage") return;
    if (type === "agentMessage" || type === "plan") {
      if (value.text) input.delta(id, "assistant_message", value.text, true);
      return;
    }
    if (type === "reasoning") {
      if (value.summary?.length) input.delta(id, "reasoning", value.summary.join("\n"), true);
      return;
    }
    if (value.changes) {
      if (completed) changes.delete(id);
      else changes.set(id, value.changes);
    }
    const title = value.command ?? value.tool ?? (value.changes ? codexFileChangeApprovalPrompt(value.changes) : type);
    const output = value.aggregatedOutput ?? JSON.stringify(value.result ?? null);
    const status =
      value.status === "failed"
        ? "failed"
        : value.status === "declined"
          ? "cancelled"
          : completed
            ? "completed"
            : "running";
    input.tool(id, {
      name: type,
      title,
      status,
      inputPreview: value.command ?? JSON.stringify(value.arguments ?? value.changes ?? {}),
      outputBytes: value.aggregatedOutput == null && value.result == null ? 0 : Buffer.byteLength(output),
    });
  }

  async function approve(method: string, params: unknown, threadId: string, turnId: string, signal: AbortSignal) {
    const request = Approval.parse(params);
    if (request.threadId !== threadId || request.turnId !== turnId) return { decision: "decline" };
    if (method === "item/permissions/requestApproval") {
      const permissions = request.permissions;
      const allow = !!permissions && (await input.approve("Grant permissions " + JSON.stringify(permissions), signal));
      return { permissions: allow ? permissions : {}, scope: "turn" };
    }
    let prompt: string;
    if (method === "item/fileChange/requestApproval") {
      prompt = codexFileChangeApprovalPrompt(changes.get(request.itemId) ?? [], request.grantRoot);
    } else {
      const cmd = Command.parse(params);
      prompt = cmd.command || cmd.networkApprovalContext ? codexCommandApprovalPrompt(cmd) : "";
    }
    const allowed = prompt && (await input.approve(prompt, signal));
    return { decision: allowed ? "accept" : "decline" };
  }
  return { item, approve };
}
