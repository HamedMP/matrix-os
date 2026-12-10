import { expect, it, vi } from "vitest";
import { setup, ready, type NativeChild } from "./claude-native-session-fixture.js";

// Frame order recorded from Claude Code 2.1.317 (ENG-628): a delegated hook can precede
// its assistant frame, and background agents keep calling tools after the first result.
function agent(child: NativeChild, id: string, background = false) {
  child.emitFrame({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Agent", input: { run_in_background: background } }] } });
  child.emitFrame({ type: "system", subtype: "task_started", session_id: "native_1", task_type: "local_agent", task_id: `agent_${id}`, tool_use_id: id, is_backgrounded: background });
}
function finished(child: NativeChild, id: string) {
  child.emitFrame({ type: "system", subtype: "task_notification", session_id: "native_1", task_id: `agent_${id}`, tool_use_id: id, status: "completed" });
}
function guard(child: NativeChild, id: string, name: string, agentId?: string, promptId = child.promptId) {
  const init = child.frames.find(f => f.request?.subtype === "initialize");
  child.emitFrame({ type: "control_request", request_id: `guard_${id}`, request: { subtype: "hook_callback", callback_id: init.request.hooks.PreToolUse.at(-1).hookCallbackIds[0], tool_use_id: id,
    input: { hook_event_name: "PreToolUse", session_id: "native_1", prompt_id: promptId, tool_use_id: id, tool_name: name, tool_input: {}, ...(agentId ? { agent_id: agentId } : {}) } } });
}
const decision = (child: NativeChild, id: string) => child.frames.find(f => f.response?.request_id === id)?.response.response;
const followUp = (child: NativeChild, id: string) => child.prompt(`followup_${id}`, `followup_${id}`, `<task-notification>\n<task-id>agent_${id}</task-id>\n</task-notification>`);
function blockedResult(child: NativeChild) {
  child.emitFrame({ type: "result", session_id: "native_1", subtype: "success", num_turns: 0, result: "UserPromptSubmit operation blocked by hook:\nNative scheduled phase unavailable.\n" });
}

it("owns a delegated tool whose PreToolUse hook arrives before its assistant frame", async () => {
  const { children, turn } = setup(); const phase = turn(); await ready();
  agent(children[0]!, "fetcher");
  guard(children[0]!, "early_fetch", "WebFetch", "agent_fetcher");
  children[0]!.emitFrame({ type: "control_request", request_id: "permission_early_fetch", request: { subtype: "can_use_tool", tool_use_id: "early_fetch", tool_name: "WebFetch", input: {}, agent_id: "agent_fetcher" } });
  await ready();
  expect(decision(children[0]!, "guard_early_fetch")).toEqual({});
  expect(phase.output.some(f => f.request_id === "permission_early_fetch")).toBe(true);
  children[0]!.result(); await phase.promise;
});

it.each([["unknown agent", "agent_unknown", undefined], ["stale prompt", "agent_fetcher", "foreground_old"]])("still denies an unobserved delegated tool from an %s", async (_label, agentId, promptId) => {
  const { children, turn } = setup(); const phase = turn(); await ready();
  agent(children[0]!, "fetcher");
  guard(children[0]!, "early_fetch", "WebFetch", agentId, promptId); await ready();
  expect(decision(children[0]!, "guard_early_fetch")).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  children[0]!.result(); await phase.promise;
});

it("still denies cron tools from a delegated agent whose hook precedes its frame", async () => {
  const { children, turn } = setup(); const phase = turn(); await ready();
  agent(children[0]!, "scheduler");
  guard(children[0]!, "early_cron", "CronCreate", "agent_scheduler"); await ready();
  expect(decision(children[0]!, "guard_early_cron")).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  children[0]!.result(); await phase.promise;
});

it("keeps native input open while a background agent runs after the first result", async () => {
  const { children, turn } = setup(); const phase = turn(); const settled = vi.fn(); void phase.promise.then(settled); await ready();
  agent(children[0]!, "researcher", true);
  children[0]!.result(); await ready();
  expect(children[0]!.ended).toBe(false);
  expect(settled).not.toHaveBeenCalled();

  children[0]!.emitFrame({ type: "assistant", parent_tool_use_id: "researcher", message: { content: [{ type: "tool_use", id: "late_search", name: "WebSearch", input: {} }] } });
  guard(children[0]!, "late_search", "WebSearch", "agent_researcher"); await ready();
  expect(decision(children[0]!, "guard_late_search")).toEqual({});
  expect(children[0]!.kill).not.toHaveBeenCalled();

  finished(children[0]!, "researcher"); followUp(children[0]!, "researcher"); await ready();
  expect(decision(children[0]!, "followup_researcher")).toMatchObject({ decision: "block" });
  blockedResult(children[0]!); await phase.promise;
  expect(children[0]!.ended).toBe(true);
  expect(phase.output.filter(f => f.type === "result")).toHaveLength(1);
});

it("waits for every background agent before retaining a scheduled session", async () => {
  const { children, turn } = setup(); const phase = turn(); const settled = vi.fn(); void phase.promise.then(settled); await ready();
  children[0]!.createJob(); agent(children[0]!, "first", true); agent(children[0]!, "second", true);
  children[0]!.result(); await ready();
  expect(settled).not.toHaveBeenCalled();

  children[0]!.emitFrame({ type: "assistant", parent_tool_use_id: "second", message: { content: [{ type: "tool_use", id: "late_fetch", name: "WebFetch", input: {} }] } });
  guard(children[0]!, "late_fetch", "WebFetch", "agent_second"); await ready();
  expect(decision(children[0]!, "guard_late_fetch")).toEqual({});

  finished(children[0]!, "first"); followUp(children[0]!, "first"); blockedResult(children[0]!); await ready();
  expect(settled).not.toHaveBeenCalled();
  finished(children[0]!, "second"); followUp(children[0]!, "second"); blockedResult(children[0]!);
  await phase.promise;
  expect(children[0]!.ended).toBe(false);
  expect(children[0]!.kill).not.toHaveBeenCalled();
  expect(phase.output.filter(f => f.type === "result")).toHaveLength(1);
});
