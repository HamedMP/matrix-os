import { createInterface } from "node:readline";
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
const threadId = "native-thread";
const turnId = "native-turn";
const notify = (method, params) => send({ method, params: { threadId, turnId, ...params } });
const done = (status, error = null) => notify("turn/completed", { turn: { id: turnId, status, error } });
const command = { type: "commandExecution", id: "tool", command: "echo hello" };
let resumed = false;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (method === "initialize") send({ id, result: {} });
  if (method === "thread/start" || method === "thread/resume") {
    resumed = method === "thread/resume" && params.threadId === threadId;
    send({ id, result: { thread: { id: threadId } } });
  }
  if (method === "turn/start") {
    if (params.approvalPolicy !== "untrusted" || params.sandboxPolicy.type !== "readOnly") process.exit(2);
    const turn = { id: turnId, status: "inProgress" };
    send({ id, result: { turn } });
    notify("turn/started", { turn });
    notify("turn/completed", { threadId: "child", turn: { id: turnId, status: "failed" } });
    if (params.input[0].text === "limit") {
      notify("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: 100, resetsAt: 1900000000 } } });
      done("failed", { codexErrorInfo: "usageLimitExceeded" });
    } else if (resumed) {
      notify("item/completed", { item: { type: "agentMessage", id: "reply", text: params.input[0].text } });
      done("completed");
    } else {
      notify("item/started", { item: { ...command, status: "inProgress" } });
      send({
        id: "approval",
        method: "item/commandExecution/requestApproval",
        params: { threadId, turnId, itemId: "tool", command: command.command },
      });
    }
  }
  if (id === "approval") {
    const allowed = result.decision === "accept";
    notify("item/completed", {
      item: { ...command, status: allowed ? "completed" : "declined", aggregatedOutput: allowed ? "hello" : "" },
    });
    const word = allowed ? "approved" : "denied";
    notify("item/agentMessage/delta", { itemId: "reply", delta: "😀" });
    notify("item/agentMessage/delta", { itemId: "reply", delta: word });
    notify("item/completed", { item: { type: "agentMessage", id: "reply", text: "😀" + word } });
    done("completed");
  }
  if (method === "turn/steer") {
    if (params.expectedTurnId !== turnId || params.threadId !== threadId || params.input[0].text !== "direction")
      process.exit(3);
    send({ id, result: { turnId } });
  }
  if (method === "turn/interrupt") {
    send({ id, result: {} });
    done("interrupted");
  }
}
