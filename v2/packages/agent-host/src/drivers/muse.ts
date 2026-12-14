import { randomBytes } from "node:crypto";
import { z } from "zod";
import { rpcLines, runLines } from "./stdio.ts";
import type { ProviderAdapter } from "../provider/ProviderAdapter.ts";

const commandId = () => {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 15);
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 63);
  const hex = bytes.toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
};
const started = z.object({ session: z.object({ sessionId: z.string().min(1).max(512) }) });
const event = z.object({
  sessionId: z.string(),
  turnId: z.string().optional(),
  terminal: z.string().optional(),
  item: z
    .object({
      turnId: z.string().optional(),
      itemId: z.string(),
      kind: z.string(),
      revision: z.int(),
      text: z.string().optional(),
      truncated: z.boolean().optional(),
      retracted: z.boolean().optional(),
    })
    .optional(),
});

export const muse: ProviderAdapter = (input) =>
  runLines(input, ["serve", "--disable-shell", "--disable-write"], (send, finish) =>
    rpcLines(send, (rpc) => {
      const turnId = commandId();
      let active: string | null = null;
      const revisions = new Map<string, number>();
      rpc.request(
        "initialize",
        { clientInfo: { name: "matrix", version: "2", title: "Matrix" }, capabilities: { requestedCapabilities: [] } },
        (value) => {
          z.object({ schema: z.object({ fingerprint: z.string() }) }).parse(value);
          rpc.notify("initialized");
          const resume = input.nativeThreadId;
          const params = resume
            ? { sessionId: resume, excludeItems: true }
            : {
                workspaceRoot: input.cwd,
                providerId: "meta",
                approvalMode: "denyUnmatched",
                ...(input.selection.model === "default" ? {} : { modelId: input.selection.model }),
              };
          rpc.request(resume ? "session/resume" : "session/start", { ...params, commandId: commandId() }, (result) => {
            const { sessionId } = started.parse(result).session;
            if (resume && sessionId !== resume) throw new Error("Session mismatch");
            active = sessionId;
            input.started(sessionId);
            rpc.request(
              "turn/start",
              {
                commandId: turnId,
                sessionId,
                input: [{ type: "text", text: input.text }],
                ...(input.selection.effort ? { reasoningEffort: input.selection.effort } : {}),
              },
              (ack) => {
                z.object({}).parse(ack);
              },
            );
          });
        },
      );
      return (method, params) => {
        if (method === "view/gap" || method === "approval/requested" || method === "userInput/requested")
          throw new Error("Unsupported interactive request");
        if (!active || !["item/updated", "item/completed", "turn/completed"].includes(method)) return;
        const frame = event.parse(params);
        if (frame.sessionId !== active) return;
        if (method === "turn/completed" && frame.turnId === turnId) {
          if (frame.terminal !== "completed" || !revisions.size) throw new Error("Agent stopped early");
          finish("completed");
          return;
        }
        const item = frame.item;
        if (item?.turnId !== turnId || item.kind !== "agentMessage" || !item.text) return;
        if (item.truncated || item.retracted || revisions.size >= 4096) throw new Error("Incomplete answer");
        if ((revisions.get(item.itemId) ?? -1) >= item.revision) return;
        revisions.set(item.itemId, item.revision);
        input.delta(item.itemId, "assistant_message", item.text, true);
      };
    }),
  );
