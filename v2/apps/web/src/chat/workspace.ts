import { ChatError, chatPortMessage } from "@mos/client/chat";
import { FollowUpRequest, FollowUpReply, WorkspaceReply, WorkspaceRequest, type ComputerId } from "@mos/contracts";
import { createRpc, type Rpc } from "../../../../packages/client/src/chat/rpc";

function connect() {
  return new Promise<MessagePort>((resolve, reject) => {
    const chat: unknown = window.matrixDesktop && Reflect.get(window.matrixDesktop, "chat");
    const request: unknown = chat && typeof chat === "object" ? Reflect.get(chat, "requestPort") : undefined;
    if (typeof request !== "function")
      return reject(new ChatError("unavailable", "Open Matrix on the desktop to use this action."));
    const id = crypto.randomUUID();
    const timeout = window.setTimeout(() => {
      window.removeEventListener("message", receive);
      reject(new ChatError("timeout", "Could not connect to the chat host."));
    }, 5000);
    function receive(event: MessageEvent<unknown>) {
      if (
        event.origin !== window.location.origin ||
        event.source !== window ||
        !event.data ||
        typeof event.data !== "object"
      )
        return;
      if (
        Reflect.get(event.data, "type") !== chatPortMessage ||
        Reflect.get(event.data, "id") !== id ||
        !event.ports[0]
      )
        return;
      window.clearTimeout(timeout);
      window.removeEventListener("message", receive);
      resolve(event.ports[0]);
    }
    window.addEventListener("message", receive);
    request(id);
  });
}
const ports = new Map<ComputerId, Rpc>();
export async function workspace<A extends WorkspaceRequest["action"]>(
  id: ComputerId,
  input: WorkspaceRequest & { action: A },
) {
  const parsed = WorkspaceRequest.safeParse(input);
  if (!parsed.success) throw new ChatError("rejected", "Check your input and try again.");
  const rpc = remote(id);
  const result = WorkspaceReply.safeParse(await rpc.request("workspace", parsed.data, 60000));
  if (!result.success || !matches(result.data, input.action))
    throw new ChatError("rejected", "Invalid workspace response.");
  return result.data;
}
function matches<A extends WorkspaceReply["action"]>(
  value: WorkspaceReply,
  action: A,
): value is Extract<WorkspaceReply, { action: A }> {
  return value.action === action;
}

function remote(id: ComputerId) {
  let rpc = ports.get(id);
  if (!rpc) {
    const port = connect();
    rpc = createRpc(port, id);
    ports.set(id, rpc);
    void port.catch(() => ports.delete(id));
  }
  return rpc;
}
export async function followUp(id: ComputerId, input: FollowUpRequest) {
  const request = FollowUpRequest.safeParse(input);
  if (!request.success) throw new ChatError("rejected", "Check your message and try again.");
  const reply = FollowUpReply.safeParse(await remote(id).request("followUp", request.data));
  if (!reply.success) throw new ChatError("rejected", "The host did not confirm delivery.");
}
