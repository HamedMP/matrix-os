// QA-only fake of the Codex CLI: the SOURCE harness of the 5.5 mid-task switch receipt (ENG-771,
// Figma 5.5, QA receipt #24e; orchestrator option b). Never ships in a host bundle; see README.md.
//
// It speaks exactly what Matrix's production Codex paths use, and no more:
//   codex --version         -> "codex-cli 0.174.0", the latest verified app-server contract.
//   codex login status      -> "Logged in using ChatGPT" (agent detection; no credential is read).
//   codex [-c …] app-server [--stdio]
//                           -> JSON-RPC over stdio for the gateway's three app-server clients:
//     model catalog         initialize, model/list (ONE model: gpt-5.6-sol)
//     native account reader initialize, config/read, account/read, account/rateLimits/read
//     background runner     initialize, config/read + account/read (the in-child account proof),
//                           thread/start|resume, turn/start, turn/interrupt, thread/delete
//   Every turn streams one progress message and one tool step, then fails with the RECORDED
//   app-server usage-limit error (`codexErrorInfo: "usageLimitExceeded"`, from the 74dfdd20f1
//   joint receipt): an `error` notification (willRetry false) and a failed `turn/completed`.
// The account is a synthetic ChatGPT subscription on the keyring credential store, so no
// auth.json is needed or read. It never contacts a provider, opens no socket and reads no credential.
import { createHash, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { requireQaRuntime } from "./qa-guard.mjs";
import { boundedText, writeReceipt } from "./qa-receipt.mjs";

const runtime = requireQaRuntime(import.meta.url, "codex");

const FAKE_CODEX_VERSION = "0.174.0";
const FAKE_CODEX_MODEL = "gpt-5.6-sol";
const ACCOUNT = { type: "chatgpt", email: "qa-codex-limit@studio-qa.invalid", planType: "plus", id: "qa-codex-subscription" };
const PROGRESS_TEXT = "Read the module; the next step is splitting it into two stages.";
// Recorded Codex app-server usage-limit error (tests/gateway/chat-account-switch-joint.test.ts).
const USAGE_LIMIT_ERROR = {
  message: "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 3:42 PM.",
  codexErrorInfo: "usageLimitExceeded", additionalDetails: null,
};
const MAX_FRAME_BYTES = 1024 * 1024;

const args = process.argv.slice(2);
const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

function appServer() {
  const threads = new Map();
  let turns = 0;

  function respond(id, result) { emit({ id, result }); }

  function startTurn(message) {
    const threadId = message.params?.threadId;
    const thread = threads.get(threadId);
    if (!thread) {
      emit({ id: message.id, error: { code: -32602, message: "unknown thread" } });
      return;
    }
    turns += 1;
    const turnId = `qa-turn-${turns}`;
    respond(message.id, { turn: { id: turnId } });
    const progress = { id: `qa-progress-${turns}`, type: "agentMessage", phase: "commentary", text: PROGRESS_TEXT };
    const step = { id: `qa-step-${turns}`, type: "mcpToolCall", server: "matrix_qa", tool: "read_module", arguments: {}, status: "completed" };
    for (const item of [progress, step]) {
      emit({ method: "item/started", params: { threadId, turnId, item, startedAtMs: Date.now() } });
      emit({ method: "item/completed", params: { threadId, turnId, item, completedAtMs: Date.now() } });
    }
    emit({ method: "error", params: { error: USAGE_LIMIT_ERROR, willRetry: false, threadId, turnId } });
    emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "failed", items: [progress, step], itemsView: "full",
      startedAt: null, completedAt: null, durationMs: null, error: USAGE_LIMIT_ERROR } } });
    const text = (Array.isArray(message.params?.input) ? message.params.input : [])
      .map((part) => (part && typeof part.text === "string" ? part.text : "")).join("\n");
    writeReceipt(runtime.home, "codex", {
      receivedAt: new Date().toISOString(), handle: runtime.handle, slot: runtime.slot, mode: "app-server", turn: turns,
      thread: thread.launch, prompt: { bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex"), text: boundedText(text) },
      stoppedAt: { kind: "usage_limit", codexErrorInfo: USAGE_LIMIT_ERROR.codexErrorInfo, threadId, turnId },
    });
  }

  const handlers = {
    initialize: () => ({ userAgent: `matrix-qa-fake-codex/${FAKE_CODEX_VERSION}`, platformFamily: "unix", platformOs: "linux",
      codexHome: `${runtime.home}/.codex` }),
    "config/read": () => ({ config: { model_provider: "openai", openai_base_url: "", chatgpt_base_url: "https://chatgpt.com/backend-api/",
      cli_auth_credentials_store: "keyring" } }),
    "account/read": () => ({ account: ACCOUNT, requiresOpenaiAuth: true }),
    "account/rateLimits/read": () => ({ rateLimits: null, rateLimitsByLimitId: null }),
    "model/list": () => ({ nextCursor: null, data: [{ id: FAKE_CODEX_MODEL, model: FAKE_CODEX_MODEL, displayName: "GPT-5.6 Sol",
      description: "Matrix QA limit fixture", hidden: false, isDefault: true, defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Matrix QA limit fixture" }], inputModalities: ["text"], serviceTiers: [] }] }),
    "thread/start": (params) => {
      const id = `qa-thread-${randomUUID()}`;
      threads.set(id, { launch: { cwd: params?.cwd ?? null, model: params?.model ?? null, approvalPolicy: params?.approvalPolicy ?? null,
        sandbox: params?.sandbox ?? null, modelProvider: params?.modelProvider ?? null } });
      return { thread: { id }, model: params?.model ?? FAKE_CODEX_MODEL, modelProvider: "openai", cwd: params?.cwd ?? process.cwd(),
        approvalPolicy: params?.approvalPolicy ?? "on-request", approvalsReviewer: "user", sandbox: {} };
    },
    "thread/resume": (params) => {
      threads.set(params.threadId, { launch: { cwd: params?.cwd ?? null, model: params?.model ?? null, approvalPolicy: params?.approvalPolicy ?? null,
        sandbox: params?.sandbox ?? null, modelProvider: params?.modelProvider ?? null, resumed: true } });
      return { thread: { id: params.threadId }, model: params?.model ?? FAKE_CODEX_MODEL, modelProvider: "openai", cwd: params?.cwd ?? process.cwd(),
        approvalPolicy: params?.approvalPolicy ?? "on-request", approvalsReviewer: "user", sandbox: {} };
    },
    "thread/delete": () => ({}),
    "thread/unsubscribe": () => ({}),
    "turn/interrupt": () => ({}),
  };

  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    if (Buffer.byteLength(line) > MAX_FRAME_BYTES) {
      process.stderr.write("matrix-qa-fake-harness(codex): input frame too large\n");
      process.exit(2);
    }
    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      process.stderr.write(`matrix-qa-fake-harness(codex): input is not JSON (${error instanceof Error ? error.name : "Error"})\n`);
      process.exit(2);
    }
    if (!message || typeof message !== "object" || !Object.hasOwn(message, "id")) return; // client notifications
    if (message.method === "turn/start") return startTurn(message);
    const handler = handlers[message.method];
    if (handler) respond(message.id, handler(message.params));
    else emit({ id: message.id, error: { code: -32601, message: "not supported by the Matrix QA fake" } });
  });
  lines.on("close", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));
}

if (args[0] === "--version" || args[0] === "-V") {
  process.stdout.write(`codex-cli ${FAKE_CODEX_VERSION}\n`);
} else if (args[0] === "login" && args[1] === "status") {
  process.stdout.write("Logged in using ChatGPT\n");
} else if (args.includes("app-server")) {
  appServer();
} else {
  process.stderr.write("matrix-qa-fake-harness(codex): unsupported invocation\n");
  process.exit(2);
}
