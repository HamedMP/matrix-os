import { createHash } from "node:crypto";
import type { FollowUpRequest, HostQueue } from "../chat.ts";
import { HostError } from "../tools/errors.ts";
import { sessionUpdate } from "./EventSink.ts";
import type { Orchestrator } from "./Orchestrator.ts";

type Update = Exclude<FollowUpRequest, { action: "steer" }>;

export async function updateQueue(host: Orchestrator, input: Update) {
  const images =
    input.action === "add" ? await Promise.all(input.attachments.map((id) => host.attachments.meta(id))) : [];
  const session = host.sink.session(input.sessionId);
  const queue: HostQueue = session.queue ?? { items: [], paused: null, revision: 0 };
  if (input.action !== "add" && input.revision !== queue.revision)
    throw new HostError("The queue changed. Check the latest messages.");
  const receipt =
    input.action === "add"
      ? {
          id: "queue-" + input.clientRequestId,
          digest: createHash("sha256").update(JSON.stringify(input)).digest("hex"),
          body: JSON.stringify({ ok: true }),
        }
      : undefined;
  if (receipt && host.sink.receipt(receipt.id, receipt.digest)) return;
  if (input.action === "add") {
    if (input.selection.harness !== session.harness || input.selection.accountId !== session.accountId)
      throw new HostError("Choose this chat’s agent.");
    if (queue.items.length >= 12) throw new HostError("The queue is full.");
    const { clientRequestId, text, selection, attachments } = input;
    queue.items.push({ clientRequestId, text, selection, attachments, images });
    if (session.status === "idle" || session.status === "failed") queue.paused = "Previous turn stopped";
  } else if (input.action === "pause") queue.paused = "Paused";
  else if (input.action === "resume") queue.paused = null;
  else {
    const index = queue.items.findIndex((m) => m.clientRequestId === input.id);
    const item = queue.items[index];
    if (!item) throw new HostError("This message has already left the queue.");
    if (input.action === "edit") {
      if (!input.text.trim() && !item.images.length) throw new HostError("Enter a message.");
      item.text = input.text;
    } else if (input.action === "remove") queue.items.splice(index, 1);
    else if (index > 0) {
      queue.items.splice(index, 1);
      queue.items.splice(index - 1, 0, item);
    }
  }
  if (!queue.items.length) queue.paused = null;
  if (queue.items.reduce((n, m) => n + m.text.length, 0) > 128000) throw new HostError("Shorten the queued messages.");
  queue.revision++;
  host.sink.commit(session.id, [sessionUpdate({ ...session, queue })], { receipt });
}
