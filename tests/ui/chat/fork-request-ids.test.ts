import { expect, it } from "vitest";
import { forkWholeChatOnce, wholeChatForkRequestId, wholeChatForkSettled } from "../../../packages/ui/src/chat/fork-request-ids";

// Fault (Codex P1-5): two clicks share request A; A's late second response clears request B, so a retry after B's
// lost response creates a duplicate fork.
it("settles a chat's pending fork id only when the request that completed still owns it", () => {
  const first = wholeChatForkRequestId("chat_settle_owner");
  wholeChatForkSettled("chat_settle_owner", first);
  const second = wholeChatForkRequestId("chat_settle_owner");
  expect(second).not.toBe(first);
  wholeChatForkSettled("chat_settle_owner", first);
  expect(wholeChatForkRequestId("chat_settle_owner")).toBe(second);
});

// Fault: concurrent clicks each send a request; the late one then interferes with the next fork.
it("coalesces concurrent forks of one chat into a single request and starts fresh after it settles", async () => {
  const sent: string[] = [];
  let release!: (value: string) => void;
  const run = (clientRequestId: string) => {
    sent.push(clientRequestId);
    return new Promise<string>((resolve) => { release = resolve; });
  };
  const a = forkWholeChatOnce("chat_coalesce", run);
  const b = forkWholeChatOnce("chat_coalesce", run);
  expect(sent).toHaveLength(1);
  release("chat_forked");
  await expect(Promise.all([a, b])).resolves.toEqual(["chat_forked", "chat_forked"]);
  void forkWholeChatOnce("chat_coalesce", run);
  expect(sent).toHaveLength(2);
  expect(sent[1]).not.toBe(sent[0]);
});

// Fault: a failed fork drops its id, so a retry after a lost response creates a second fork.
it("keeps the request id after a failure so the retry replays the same fork", async () => {
  const sent: string[] = [];
  await expect(forkWholeChatOnce("chat_retry_same", async (id) => { sent.push(id); throw new Error("offline"); })).rejects.toThrow("offline");
  await forkWholeChatOnce("chat_retry_same", async (id) => { sent.push(id); return id; });
  expect(sent[1]).toBe(sent[0]);
});
