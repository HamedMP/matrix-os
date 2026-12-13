// QA-only fake of the Claude Code CLI: the SOURCE harness of the 5.5 mid-task switch receipt
// (ENG-771, Figma 5.5, QA receipt #24e). Never ships in a host bundle; see README.md.
//
// It speaks exactly what Matrix's production Claude paths use, and no more:
//   claude --version            -> "0.0.1 (Claude Code)": parseable, below the native floor,
//                                  so Chat uses the plain stream-json launch (no native session).
//   claude auth status [--json] -> a synthetic signed-in identity (no credential is read).
//   stream-json mode            -> answers the SDK `initialize` control request with ONE model
//                                  (model discovery), and stops every user turn at Claude Code's
//                                  real weekly usage limit: a rejected `rate_limit_event`
//                                  (seven_day) plus the weekly-limit error `result` in UTC, the
//                                  shapes WS-5's limit producer recognises (claude-usage-failure.ts).
// It never contacts a model provider, opens no socket and reads no credential.
import { createHash, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { requireQaRuntime } from "./qa-guard.mjs";
import { boundedText, writeReceipt } from "./qa-receipt.mjs";

const runtime = requireQaRuntime(import.meta.url, "claude");

const FAKE_CLAUDE_VERSION = "0.0.1";
const FAKE_CLAUDE_MODEL = "claude-sonnet-5";
const QA_EMAIL = "qa-claude-limit@studio-qa.invalid";
const PROGRESS_TEXT = "Read the module; the next step is splitting it into two stages.";
const MAX_FRAME_BYTES = 1024 * 1024;
const WATCHDOG_MS = 30_000;

const args = process.argv.slice(2);
const flag = (name) => {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : undefined;
};
const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

/** Claude Code's weekly-limit line, with a reset written in UTC two days ahead on the hour. */
function weeklyLimit(now = Date.now()) {
  const reset = new Date(Math.floor(now / 3_600_000) * 3_600_000 + 48 * 3_600_000);
  const month = reset.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  const hour = reset.getUTCHours() % 12 || 12;
  const text = `You've hit your weekly limit · resets ${month} ${reset.getUTCDate()}, ${hour}${reset.getUTCHours() < 12 ? "am" : "pm"} (UTC)`;
  return { text, reset };
}

function streamMode() {
  if (flag("--input-format") !== "stream-json" || flag("--output-format") !== "stream-json") {
    process.stderr.write("matrix-qa-fake-harness(claude): only stream-json input and output are supported\n");
    process.exit(2);
  }
  const sessionId = randomUUID();
  const model = flag("--model") ?? FAKE_CLAUDE_MODEL;
  let limited = false;
  const watchdog = setTimeout(() => process.exit(limited ? 1 : 0), WATCHDOG_MS);

  function stopAtLimit(prompt) {
    const { text, reset } = weeklyLimit();
    write({ type: "system", subtype: "init", session_id: sessionId, model, cwd: process.cwd(), tools: ["Read"],
      claude_code_version: FAKE_CLAUDE_VERSION, permissionMode: flag("--permission-mode") ?? "default" });
    write({ type: "stream_event", session_id: sessionId, event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } });
    write({ type: "stream_event", session_id: sessionId, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: PROGRESS_TEXT } } });
    write({ type: "stream_event", session_id: sessionId, event: { type: "content_block_stop", index: 0 } });
    write({ type: "stream_event", session_id: sessionId, event: { type: "content_block_start", index: 1,
      content_block: { type: "tool_use", id: "toolu_qa_fake_read", name: "Read", input: { file_path: `${process.cwd()}/README.md` } } } });
    write({ type: "stream_event", session_id: sessionId, event: { type: "content_block_stop", index: 1 } });
    write({ type: "rate_limit_event", uuid: randomUUID(), session_id: sessionId, rate_limit_info: {
      status: "rejected", resetsAt: Math.floor(reset.getTime() / 1000), rateLimitType: "seven_day",
      overageStatus: "rejected", isUsingOverage: false } });
    write({ type: "result", subtype: "error", is_error: true, result: text, session_id: sessionId });
    limited = true;
    writeReceipt(runtime.home, "claude", {
      receivedAt: new Date().toISOString(), handle: runtime.handle, slot: runtime.slot, mode: "stream-json",
      cwd: process.cwd(), model, permissionMode: flag("--permission-mode") ?? null, sessionId,
      prompt: { bytes: Buffer.byteLength(prompt), sha256: createHash("sha256").update(prompt).digest("hex"), text: boundedText(prompt) },
      stoppedAt: { kind: "weekly_limit", window: "week", resetsAt: reset.toISOString(), result: text },
    });
  }

  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    if (Buffer.byteLength(line) > MAX_FRAME_BYTES) {
      process.stderr.write("matrix-qa-fake-harness(claude): input frame too large\n");
      process.exit(2);
    }
    let frame;
    try {
      frame = JSON.parse(line);
    } catch (error) {
      process.stderr.write(`matrix-qa-fake-harness(claude): input is not JSON (${error instanceof Error ? error.name : "Error"})\n`);
      process.exit(2);
    }
    if (frame?.type === "control_request" && typeof frame.request_id === "string") {
      // Model discovery reads the initialize result; every other request is acknowledged empty.
      const response = frame.request?.subtype === "initialize" ? {
        commands: [], agents: [], output_style: "default", available_output_styles: ["default"], account: {},
        models: [{ value: FAKE_CLAUDE_MODEL, resolvedModel: FAKE_CLAUDE_MODEL, displayName: "Claude Sonnet 5",
          description: "Matrix QA limit fixture" }],
      } : {};
      write({ type: "control_response", response: { subtype: "success", request_id: frame.request_id, response } });
      return;
    }
    if (frame?.type === "user" && !limited) {
      const content = frame.message?.content;
      stopAtLimit(typeof content === "string" ? content : JSON.stringify(content ?? ""));
    }
  });
  lines.on("close", () => {
    clearTimeout(watchdog);
    process.exit(limited ? 1 : 0);
  });
}

if (args[0] === "--version" || args[0] === "-v") {
  process.stdout.write(`${FAKE_CLAUDE_VERSION} (Claude Code)\n`);
} else if (args[0] === "auth" && args[1] === "status") {
  process.stdout.write(`${JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty",
    email: QA_EMAIL, subscriptionType: "max", configDirectory: `${runtime.home}/.claude` })}\n`);
} else if (args.includes("--input-format") || args.includes("--output-format")) {
  streamMode();
} else {
  process.stderr.write("matrix-qa-fake-harness(claude): unsupported invocation\n");
  process.exit(2);
}
