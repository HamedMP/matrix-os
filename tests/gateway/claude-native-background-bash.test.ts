import { expect, it, vi } from "vitest";
import { createClaudeChatProviderAdapter } from "../../packages/gateway/src/chat/claude-provider-adapter.js";
import { input, ready, setup, type NativeChild } from "./claude-native-session-fixture.js";

// Real adapter, routine hook and session pool; only the native child and the routine runtime are fixtures.
async function start() {
  const { children, pool, spawnFn } = setup(), registerChat = vi.fn();
  const adapter = createClaudeChatProviderAdapter({ homePath: "/owner", spawnFn, nativeSessions: pool,
    resolveNativeProtocol: async () => ({ command: "/qualified/claude", qualified: true }),
    resolveSessionSource: async () => ({ fingerprint: "source_a", schedulingAllowed: true }),
    resolveCredentialLaunch: async () => ({ env: {} }),
    routineCli: { runtime: { registerChat }, binPath: "/matrix", endpoint: "http://127.0.0.1:4000/api/routine-cli/execute" } });
  const events = (async () => { const all = []; for await (const event of adapter.start(input())) all.push(event); return all; })();
  await vi.waitFor(() => expect(children[0]?.promptId).toBeTruthy()); await ready();
  const child = children[0]!;
  child.emitFrame({ type: "assistant", message: { content: [{ type: "tool_use", id: "researcher", name: "Agent", input: { run_in_background: true } }] } });
  child.emitFrame({ type: "system", subtype: "task_started", session_id: "native_1", task_type: "local_agent", task_id: "agent_researcher", tool_use_id: "researcher", is_backgrounded: true });
  return { child, events, registerChat };
}
function bash(child: NativeChild, id: string, command: string, agentId?: string) {
  child.emitFrame({ type: "assistant", parent_tool_use_id: agentId ? "researcher" : null, message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
  const init = child.frames.find(f => f.request?.subtype === "initialize");
  child.emitFrame({ type: "control_request", request_id: `bash_${id}`, request: { subtype: "hook_callback", callback_id: init.request.hooks.PreToolUse.find((h: any) => h.matcher === "Bash").hookCallbackIds[0], tool_use_id: id,
    input: { hook_event_name: "PreToolUse", session_id: "native_1", prompt_id: child.promptId, tool_use_id: id, tool_name: "Bash", tool_input: { command }, ...(agentId ? { agent_id: agentId } : {}) } } });
}
const decision = (child: NativeChild, id: string) => child.frames.find(f => f.response?.request_id === `bash_${id}`)?.response.response;
async function finish(child: NativeChild, events: Promise<unknown[]>) {
  child.emitFrame({ type: "system", subtype: "task_notification", session_id: "native_1", task_id: "agent_researcher", tool_use_id: "researcher", status: "completed" });
  child.result();
  expect((await events).at(-1)).toEqual({ type: "run.completed", outcome: "completed" });
  expect(child.ended).toBe(true);
  expect(child.kill).not.toHaveBeenCalled();
}

it("answers a background agent's Bash hook after the turn result", async () => {
  const { child, events } = await start();
  child.result(); await ready();
  bash(child, "late_bash", "ls -la", "agent_researcher"); await ready();
  expect(decision(child, "late_bash")).toEqual({});
  await finish(child, events);
});

it.each([["a background agent", "agent_researcher"], ["the finished root turn", undefined]])("denies a routine command from %s after the turn result", async (_label, agentId) => {
  const { child, events, registerChat } = await start();
  child.emitFrame({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "late_routine", name: "Bash" } } });
  child.result(); await ready();
  bash(child, "late_routine", "matrix routines list", agentId); await ready();
  expect(decision(child, "late_routine")).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  expect(registerChat).not.toHaveBeenCalled();
  await finish(child, events);
});
