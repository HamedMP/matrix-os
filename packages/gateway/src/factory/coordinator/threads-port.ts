/**
 * The coordinator's default thread port: run threads and factory messages
 * written straight to the store (Control Tower and the card chat read them).
 * The thread service (spec 2730 "Talking to employees") replaces it to mirror
 * messages to Slack, Linear and GitHub and to deliver them to agents.
 */
import { FACTORY_LIMITS, newFactoryId, utf8Bytes } from "@matrix-os/contracts/factory";
import type { FactoryRepository } from "../store/repository.js";
import type { FactoryEventHub } from "./events.js";
import type { CoordinatorThreadsPort } from "./types.js";

/** Cut text to a UTF-8 byte budget without splitting a character. */
export function truncateBytes(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const cut = Buffer.from(text, "utf8").subarray(0, Math.max(0, maxBytes - 3)).toString("utf8").replace(/�+$/, "");
  return `${cut}...`;
}

export function createStoreThreadsPort(options: { store: FactoryRepository; events?: FactoryEventHub; now?: () => Date }): CoordinatorThreadsPort {
  const now = options.now ?? (() => new Date());
  return {
    async openRunThread(run, card) {
      const thread = await options.store.createThread({ id: newFactoryId("thr"), kind: "run", runId: run.id, chatId: card?.chatId ?? null });
      return { threadId: thread.id };
    },
    async postFactoryMessage(threadId, body, opts) {
      const id = newFactoryId("msg");
      const { message, duplicate } = await options.store.appendMessage({
        id, threadId, author: opts.author, authorName: opts.authorName ?? null, member: true, channel: "control_tower",
        sourceId: opts.sourceId ?? `factory:${id}`, body: truncateBytes(body, FACTORY_LIMITS.messageBytes),
        questionId: opts.questionId ?? null, agentDelivery: null,
      });
      if (!duplicate && options.events) {
        const thread = await options.store.getThread(threadId);
        const run = thread?.run_id ? await options.store.getRun(thread.run_id) : undefined;
        options.events.publish({
          event: { type: "message.created", threadId, messageId: message.id, seq: message.seq, at: now().toISOString() },
          projectId: run?.project_id ?? null,
        });
      }
      return { messageId: message.id };
    },
  };
}
