import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

const session_id = "f10b0948-6dde-40fa-be4d-26dbfae88421";
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
const emit = (frame) => send({ ...frame, session_id, uuid: randomUUID(), parent_tool_use_id: null });
const stream = (event) => emit({ type: "stream_event", event });
const block = (index, type, text) => {
  stream({ type: "content_block_start", index, content_block: { type, [type]: "" } });
  stream({ type: "content_block_delta", index, delta: { type: type + "_delta", [type]: text } });
  stream({ type: "content_block_stop", index });
  emit({ type: "assistant", message: { id: "msg_1", role: "assistant", content: [{ type, [type]: text }] } });
};
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.type === "control_request") {
    send({ type: "control_response", response: { subtype: "success", request_id: frame.request_id, response: {} } });
  }
  if (frame.type === "user") {
    emit({ type: "system", subtype: "init", tools: ["Bash"] });
    stream({ type: "message_start", message: { id: "msg_1", role: "assistant", content: [] } });
    block(0, "thinking", "thinking");
    block(1, "text", "before");
    send({
      type: "control_request",
      request_id: "permission",
      request: { subtype: "can_use_tool", tool_name: "Bash", tool_use_id: "tool", input: { command: "echo hello" } },
    });
  }
  if (frame.type === "control_response" && frame.response.request_id === "permission") {
    block(2, "text", frame.response.response.behavior);
    emit({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "done",
      usage: { input_tokens: 3, output_tokens: 2 },
    });
    break;
  }
}
