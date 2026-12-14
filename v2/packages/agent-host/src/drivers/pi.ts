import { isAbsolute } from "node:path";
import { z } from "zod";
import { runLines } from "./stdio.ts";
import type { ProviderAdapter } from "../provider/ProviderAdapter.ts";

const event = z.object({
  type: z.string(),
  command: z.string().optional(),
  success: z.boolean().optional(),
  data: z.unknown().optional(),
  message: z.object({ stopReason: z.string().optional() }).optional(),
  assistantMessageEvent: z
    .object({
      type: z.string(),
      contentIndex: z.int().optional(),
      delta: z.string().optional(),
      content: z.unknown().optional(),
    })
    .optional(),
});
const session = z.object({ sessionFile: z.string().min(1).max(4096).refine(isAbsolute) });

export const pi: ProviderAdapter = (input) => {
  const resume = input.nativeThreadId;
  if (resume && !isAbsolute(resume)) throw new Error("Invalid session file");
  const args = [
    "--mode",
    "rpc",
    ...(resume ? ["--session", resume] : []),
    ...(input.selection.model === "default" ? [] : ["--model", input.selection.model]),
    ...(input.selection.effort ? ["--thinking", input.selection.effort] : []),
    "--no-tools",
    "--no-extensions",
  ];
  return runLines(input, args, (send, finish) => {
    let started = false;
    let message = 0;
    let received = false;
    send({ type: "get_state" });
    return (raw) => {
      const frame = event.parse(raw);
      if (frame.type === "response") {
        if (!frame.success) throw new Error("Agent request failed");
        if (frame.command === "get_state" && !started) {
          const { sessionFile } = session.parse(frame.data);
          if (resume && resume !== sessionFile) throw new Error("Session mismatch");
          started = true;
          input.started(sessionFile);
          send({ type: "prompt", message: input.text });
        }
        return;
      }
      if (!started) return;
      if (frame.type === "message_start") message++;
      if (frame.type === "message_update" && frame.assistantMessageEvent) {
        const { contentIndex = 0, delta, content, type } = frame.assistantMessageEvent;
        const key = message + "-" + contentIndex;
        if (type === "text_delta" && delta) {
          input.delta(key, "assistant_message", delta);
          received = true;
        }
        if (type === "text_end" && typeof content === "string" && content) {
          input.delta(key, "assistant_message", content, true);
          received = true;
        }
        if (type === "thinking_delta" && delta) input.delta(key, "reasoning", delta);
      }
      if (frame.type === "message_end") {
        if (frame.message?.stopReason === "error") throw new Error("Agent failed");
        if (frame.message?.stopReason === "aborted") finish("interrupted");
      }
      if (frame.type === "agent_end") {
        if (!received) throw new Error("Empty response");
        finish("completed");
      }
    };
  });
};
