import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { input, ready, setup, type NativeChild } from "./claude-native-session-fixture.js";
import { createClaudeRoutineHook } from "../../packages/gateway/src/chat/claude-routine-hook.js";

// A delegated Bash PreToolUse callback can precede its assistant frame (ENG-628). The callback
// waits briefly for that frame, and the recorded command still has to prove it.
function agent(child: NativeChild, background = false) {
  child.emitFrame({ type: "assistant", message: { content: [{ type: "tool_use", id: "researcher", name: "Agent", input: {} }] } });
  child.emitFrame({ type: "system", subtype: "task_started", session_id: "native_1", task_type: "local_agent", task_id: "agent_researcher", tool_use_id: "researcher", is_backgrounded: background });
}
function callback(child: NativeChild, id: string, command = "ls -la", agentId = "agent_researcher") {
  const init = child.frames.find(f => f.request?.subtype === "initialize");
  child.emitFrame({ type: "control_request", request_id: `bash_${id}`, request: { subtype: "hook_callback", callback_id: init.request.hooks.PreToolUse.find((h: any) => h.matcher === "Bash").hookCallbackIds[0], tool_use_id: id,
    input: { hook_event_name: "PreToolUse", session_id: "native_1", prompt_id: child.promptId, tool_use_id: id, tool_name: "Bash", tool_input: { command }, agent_id: agentId } } });
}
function assistant(child: NativeChild, id: string, command = "ls -la") {
  child.emitFrame({ type: "assistant", parent_tool_use_id: "researcher", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
}
const decision = (child: NativeChild, id: string) => child.frames.find(f => f.response?.request_id === `bash_${id}`)?.response.response;
const denied = { hookSpecificOutput: { permissionDecision: "deny" } };
async function begin(background = false) {
  const native = setup(), phase = native.turn(); await ready();
  const child = native.children[0]!; agent(child, background);
  return { ...native, phase, child };
}

describe("delegated Bash callback before its assistant frame", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("is allowed once the frame proves the command", async () => {
    const { child, phase } = await begin();
    callback(child, "early"); await ready();
    expect(decision(child, "early")).toBeUndefined();
    assistant(child, "early"); await ready();
    expect(decision(child, "early")).toEqual({});
    await vi.advanceTimersByTimeAsync(5_000);
    expect(child.frames.filter(f => f.response?.request_id === "bash_early")).toHaveLength(1);
    child.result(); await phase.promise;
  });

  it("is still held when the tool's stream start precedes its full frame", async () => {
    const { child, phase } = await begin();
    child.emitFrame({ type: "stream_event", parent_tool_use_id: "researcher", event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "early", name: "Bash" } } });
    callback(child, "early"); await ready();
    expect(decision(child, "early")).toBeUndefined();
    assistant(child, "early"); await ready();
    expect(decision(child, "early")).toEqual({});
    child.result(); await phase.promise;
  });

  it("is denied when the frame records another command", async () => {
    const { child, phase } = await begin();
    callback(child, "early"); await ready();
    assistant(child, "early", "rm -rf build"); await ready();
    expect(decision(child, "early")).toMatchObject(denied);
    child.result(); await phase.promise;
  });

  it("is denied when the frame never arrives, and a late frame changes nothing", async () => {
    const { child, phase } = await begin();
    callback(child, "early"); await ready();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(decision(child, "early")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(decision(child, "early")).toMatchObject(denied);
    assistant(child, "early"); await ready();
    expect(child.frames.filter(f => f.response?.request_id === "bash_early")).toHaveLength(1);
    child.result(); await phase.promise;
  });

  it("is denied at once from an agent this phase does not own", async () => {
    const { child, phase } = await begin();
    callback(child, "early", "ls -la", "agent_unknown"); await ready();
    expect(decision(child, "early")).toMatchObject(denied);
    child.result(); await phase.promise;
  });

  it("denies callbacks past the waiter cap and frees a slot when one settles", async () => {
    const { child, phase } = await begin();
    for (let index = 0; index < 8; index++) callback(child, `held_${index}`);
    callback(child, "overflow"); await ready();
    expect(decision(child, "overflow")).toMatchObject(denied);
    assistant(child, "held_0"); callback(child, "next"); await ready();
    expect(decision(child, "held_0")).toEqual({});
    expect(decision(child, "next")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2_000);
    for (const id of ["held_1", "held_7", "next"]) expect(decision(child, id)).toMatchObject(denied);
    expect(child.kill).not.toHaveBeenCalled();
    child.result(); await phase.promise;
  });

  it("is denied when the Run aborts", async () => {
    const controller = new AbortController(), native = setup();
    const phase = native.turn({ ...input(), signal: controller.signal }); await ready();
    const child = native.children[0]!; agent(child); callback(child, "early"); await ready();
    const rejected = expect(phase.promise).rejects.toMatchObject({ kind: "aborted" });
    controller.abort(); await ready(); await rejected;
    expect(decision(child, "early")).toMatchObject(denied);
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("is denied when the session pool closes", async () => {
    const { child, phase, pool } = await begin();
    callback(child, "early"); await ready();
    const rejected = expect(phase.promise).rejects.toMatchObject({ kind: "aborted" });
    await pool.close(); await rejected;
    expect(decision(child, "early")).toMatchObject(denied);
  });

  it("is denied when the phase ends and cannot carry into a retained session's next phase", async () => {
    const { child, phase, turn } = await begin();
    child.createJob(); callback(child, "early"); await ready();
    child.result(); await phase.promise;
    expect(decision(child, "early")).toMatchObject(denied);
    const next = turn({ ...input("run_2"), resumeState: { sessionId: "native_1" } }); await ready();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(child.frames.filter(f => f.response?.request_id === "bash_early")).toHaveLength(1);
    child.result(); await next.promise;
  });

  it("keeps waiting after the turn result while its background agent runs", async () => {
    const { child, phase } = await begin(true);
    child.result(); await ready();
    callback(child, "late"); await ready();
    expect(decision(child, "late")).toBeUndefined();
    assistant(child, "late"); await ready();
    expect(decision(child, "late")).toEqual({});
    child.emitFrame({ type: "system", subtype: "task_notification", session_id: "native_1", task_id: "agent_researcher", tool_use_id: "researcher", status: "completed" });
    child.result(); await phase.promise;
  });

  it("is dropped without a reply when Claude cancels the callback", async () => {
    const { child, phase } = await begin();
    callback(child, "early"); await ready();
    child.emitFrame({ type: "control_cancel_request", request_id: "bash_early" });
    assistant(child, "early"); await vi.advanceTimersByTimeAsync(5_000);
    expect(decision(child, "early")).toBeUndefined();
    child.result(); await phase.promise;
  });

  it("still hands a proven routine command to the hook, which denies it", async () => {
    const frames: any[] = [], execute = vi.fn(async () => "unexpected");
    const hook = createClaudeRoutineHook({ signal: new AbortController().signal, write: async raw => { frames.push(JSON.parse(raw)); },
      startInput: async () => {}, fail: () => { throw new Error("unexpected hook failure"); }, execute });
    await hook.start(); const init = frames[0], native = setup();
    const phase = native.turn(input(), {}, init.request.hooks.PreToolUse[0].hookCallbackIds[0], init.request_id); await ready();
    const child = native.children[0]!; agent(child);
    callback(child, "early", "matrix routines list"); await ready();
    expect(phase.output.some(f => f.request_id === "bash_early")).toBe(false);
    assistant(child, "early", "matrix routines list"); await ready();
    for (const frame of phase.output) hook.handle(frame);
    await ready();
    expect(frames.find(f => f.response?.request_id === "bash_early")?.response.response).toMatchObject(denied);
    expect(execute).not.toHaveBeenCalled();
    child.result(); await phase.promise; await hook.close();
  });
});
