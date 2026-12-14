// Named native API/RPC/model producer fixture. NOT the native Pi executable or its loader.
// The production owned extension, retained FD, Matrix source, fixed CLI, HTTP and PG stay real.
import { createInterface } from "node:readline";
import { readFile, appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const config = JSON.parse(await readFile(process.argv[2], "utf8"));
const args = process.argv.slice(3), sessionId = args[args.indexOf("--session-id") + 1];
const tools = new Map(), frames = createInterface({ input: process.stdin });
const toolCallHandlers = [];
for (let n = 0; n < args.length; n++) if (args[n] === "--extension" && args[n + 1].endsWith(".mjs")) {
  const extension = await import(pathToFileURL(args[n + 1]).href);
  extension.default({
    registerTool(tool) { tools.set(tool.name, tool); },
    on(event, handler) { if (event === "tool_call") toolCallHandlers.push(handler); },
  });
}
let outputEnded = false;
const emit = value => { if (!outputEnded) process.stdout.write(JSON.stringify(value) + "\n"); };
const record = value => appendFile(config.records, JSON.stringify(value) + "\n");
let controller, call, releaseObservation, pendingStateId, prompted = false;
// Arm before execute can write its FD callback: the ACK may arrive during record().
const observation = new Promise(resolve => { releaseObservation = resolve; });
let acknowledgeObservation;
const observationAcknowledged = new Promise(resolve => { acknowledgeObservation = resolve; });
async function allowedByToolCallGate(toolName, input, signal) {
  for (const handle of toolCallHandlers) {
    const decision = await handle({ toolName, input }, { hasUI: false, signal });
    if (decision?.block) return false;
  }
  return true;
}
const execute = async () => {
  const tool = tools.get("matrix_routines");
  if (!tool) { await record({ missingTool: true }); emit({ type: "agent_end", messages: [] }); emit({ type: "agent_settled" }); return; }
  controller = new AbortController();
  const event = { type: "tool_execution_start", toolName: "matrix_routines", toolCallId: "call_owned", args: config.operation, ...config.event };
  // Model this subprocess's noninteractive native tool_call boundary before execution.
  if (!await allowedByToolCallGate("matrix_routines", config.operation, controller.signal)) {
    throw new Error("The Pi permission gate blocked the routine fixture call");
  }
  const observe = () => emit(event);
  if (config.order !== "fd-first") observe();
  if (config.terminalBefore) emit({ type: "tool_execution_end", toolName: "matrix_routines", toolCallId: "call_owned", isError: false, result: {} });
  call = tool.execute(config.callId ?? "call_owned", config.operation, controller.signal, () => {}, { sessionManager: { getSessionId: () => config.sessionId ?? sessionId } });
  if (config.order === "fd-first") {
    // Child writes the callback before the parent sends this explicit observation barrier.
    if (config.ackBeforeObservationWait) await observationAcknowledged;
    await record({ fdStarted: true, ...(config.ackBeforeObservationWait ? { observationAcknowledged: true } : {}) });
    await observation; observe();
  }
  const result = await call; await record({ result: result.content[0].text });
  emit({ type: "tool_execution_end", toolName: "matrix_routines", toolCallId: "call_owned", isError: false, result });
  if (config.duplicate) await record({ duplicate: (await tool.execute("call_owned", config.operation, controller.signal, () => {}, { sessionManager: { getSessionId: () => sessionId } })).content[0].text });
  if (!config.hold) { emit({ type: "turn_end" }); emit({ type: "agent_end", messages: [] }); emit({ type: "agent_settled" }); }
};
for await (const line of frames) {
  const frame = JSON.parse(line);
  if (frame.type === "get_state") {
    if (config.holdStateResponse) { pendingStateId = frame.id; await record({ waitingState: true }); }
    else emit({ type: "response", id: frame.id, command: "get_state", success: true, data: { sessionId } });
  }
  if (frame.type === "fixture_state") {
    await record({ releasedState: true });
    emit({ type: "response", id: pendingStateId, command: "get_state", success: frame.success, data: { sessionId } });
    emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "AFTER-STATE" } });
    emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "AFTER-STATE" }] } });
  }
  if (frame.type === "steer" && config.holdStateResponse) await record({ steer: frame.message });
  if (frame.type === "prompt") {
    if (prompted) throw new Error("Duplicate prompt");
    prompted = true;
    const enabledTools = args[args.indexOf("--tools") + 1];
    const guard = new AbortController();
    const unattendedWriteAllowed = enabledTools.split(",").includes("write")
      && await allowedByToolCallGate("write", { path: "fixture.txt" }, guard.signal);
    await record({ prompt: true, message: frame.message, tools: enabledTools, unattendedWriteAllowed });
    emit({ type: "agent_start" });
    emit({ type: "turn_start" });
    void execute();
  }
  if (frame.type === "fixture_observe") { acknowledgeObservation(); releaseObservation?.(); }
  if (frame.type === "fixture_terminal") emit({ type: "tool_execution_end", toolName: "matrix_routines", toolCallId: "call_owned", result: {}, isError: frame.isError });
  if (frame.type === "fixture_cancel") controller?.abort();
  if (frame.type === "fixture_end") { emit({ type: "agent_end", messages: [] }); if (!config.holdDrain) emit({ type: "agent_settled" }); }
  if (frame.type === "fixture_error") emit({ type: "message_end", message: { role: "assistant", stopReason: "error" } });
  if (frame.type === "fixture_settle") emit({ type: "agent_settled" });
  if (frame.type === "fixture_eof") { outputEnded = true; process.stdout.end(); }
  if (frame.type === "abort") { controller?.abort(); process.exit(0); }
}
