/**
 * `matrix factory done|ask|reply|evidence` (spec 2730 "Runner", "Auth matrix"):
 * the commands an agent in a factory stage tab uses to finish, ask a person,
 * answer people, and attach evidence. They call this machine's gateway
 * (`/api/factory/local/*`) with the local terminal-agent token plus the
 * stage's own token from `$MATRIX_FACTORY_STAGE_DIR/.token` and this tab's
 * terminal caller identity; the runner binds each call to the active stage run
 * and its own tab. `matrix-factory` in the host bundle is a
 * wrapper for `matrix factory`.
 */
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { defineCommand } from "citty";
import {
  FACTORY_LOCAL_API_BASE, FactoryLocalAskBodySchema, FactoryLocalDoneBodySchema, FactoryLocalDoneResponseSchema,
  FactoryLocalEvidenceBodySchema, FactoryLocalReplyBodySchema, StageRunIdSchema, factoryErrorCopy,
} from "@matrix-os/contracts/factory";
import { resolveLocalTerminalConnection } from "../local-terminal-connection.js";
import { terminalCallerFromEnv } from "../terminal-agent-client.js";

/** Must match the runner's `FACTORY_STAGE_TOKEN_HEADER`. */
export const FACTORY_STAGE_TOKEN_HEADER = "x-matrix-factory-stage-token";
/** Must match the runner's caller headers: the runner binds each call to the stage's own tab. */
export const FACTORY_CALLER_SESSION_HEADER = "x-matrix-terminal-session";
export const FACTORY_CALLER_PANE_HEADER = "x-matrix-terminal-pane";
const TIMEOUT_MS = 15_000;
const STDIN_MAX_BYTES = 9 * 1024;

export class FactoryCliError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "FactoryCliError";
  }
}

export interface FactoryStageContext {
  stageRunId: string;
  stageDir: string;
  token: string;
}

/** The stage this tab belongs to, from the environment the runner's template set. */
export async function resolveFactoryStage(env: NodeJS.ProcessEnv = process.env): Promise<FactoryStageContext> {
  const stageRunId = env.MATRIX_FACTORY_STAGE_RUN ?? "";
  const stageDir = env.MATRIX_FACTORY_STAGE_DIR ?? "";
  if (!StageRunIdSchema.safeParse(stageRunId).success || !isAbsolute(stageDir) || !stageDir.endsWith(`/${stageRunId}`)) {
    throw new FactoryCliError("not_in_stage", "Run this inside a factory stage tab.");
  }
  const path = join(stageDir, ".token");
  let token = "";
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0 || info.size > 128) throw new FactoryCliError("not_in_stage", "This stage's token is not readable.");
    token = (await readFile(path, "utf8")).trim();
  } catch (error: unknown) {
    if (error instanceof FactoryCliError) throw error;
    throw new FactoryCliError("not_in_stage", "This stage's token is not readable.");
  }
  if (!/^[a-f0-9]{64}$/.test(token)) throw new FactoryCliError("not_in_stage", "This stage's token is not readable.");
  return { stageRunId, stageDir, token };
}

export type FactoryLocalVerb = "done" | "ask" | "reply" | "evidence";

const SCHEMAS = {
  done: FactoryLocalDoneBodySchema,
  ask: FactoryLocalAskBodySchema,
  reply: FactoryLocalReplyBodySchema,
  evidence: FactoryLocalEvidenceBodySchema,
} as const;

export interface FactoryCliDeps {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  connection?: { gatewayUrl: string; token: string };
}

/** Validate the body (sizes, ids, paths) and post it; returns the gateway's JSON body. */
export async function postFactoryLocal(verb: FactoryLocalVerb, input: Record<string, unknown>, deps: FactoryCliDeps = {}): Promise<unknown> {
  const env = deps.env ?? process.env;
  const stage = await resolveFactoryStage(env);
  const parsed = SCHEMAS[verb].safeParse({ ...input, stageRunId: stage.stageRunId });
  if (!parsed.success) {
    const tooLong = parsed.error.issues.some((issue) => issue.code === "too_big" || /KiB|bytes/i.test(issue.message));
    throw new FactoryCliError("invalid_input", tooLong ? "The text is too long (8 KiB for replies, 4 KiB for questions)." : "Invalid arguments. Run `matrix factory --help`.");
  }
  const caller = terminalCallerFromEnv(env);
  const connection = caller ? deps.connection ?? await resolveLocalTerminalConnection({}, env) : null;
  if (!caller || !connection) throw new FactoryCliError("not_in_stage", "Run this inside a Matrix terminal.");
  const fetchImpl = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${connection.gatewayUrl}${FACTORY_LOCAL_API_BASE}/${verb}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${connection.token}`, [FACTORY_STAGE_TOKEN_HEADER]: stage.token, "content-type": "application/json",
        [FACTORY_CALLER_SESSION_HEADER]: caller.sessionName, [FACTORY_CALLER_PANE_HEADER]: caller.paneId,
      },
      body: JSON.stringify(parsed.data),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error: unknown) {
    throw new FactoryCliError("local_gateway_unavailable", `The gateway could not be reached (${error instanceof Error ? error.name : "error"}).`);
  }
  const body = await response.json().catch((error: unknown) => {
    throw new FactoryCliError("local_gateway_unavailable", `The gateway sent an unreadable reply (${error instanceof Error ? error.name : "error"}).`);
  });
  if (!response.ok) {
    const code = (body as { error?: { code?: unknown } })?.error?.code;
    throw new FactoryCliError(typeof code === "string" ? code : "request_failed", factoryErrorCopy(code));
  }
  return body;
}

/** Text from the positional argument, or stdin when it is `-`. */
async function textArg(value: unknown): Promise<string> {
  if (value !== "-") return typeof value === "string" ? value : "";
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > STDIN_MAX_BYTES) throw new FactoryCliError("invalid_input", "The text is too long (8 KiB for replies, 4 KiB for questions).");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

function report(error: unknown): void {
  const message = error instanceof FactoryCliError ? error.message : "The factory command failed.";
  console.error(`matrix factory: ${message}`);
  process.exitCode = 1;
}

const doneCommand = defineCommand({
  meta: { name: "done", description: "Finish the stage: validates result.json in the stage folder" },
  args: {},
  async run() {
    try {
      const result = FactoryLocalDoneResponseSchema.parse(await postFactoryLocal("done", {}));
      if (result.accepted) {
        console.log("Stage result accepted.");
        return;
      }
      console.error("The result was not accepted:");
      for (const problem of result.problems) console.error(`- ${problem}`);
      process.exitCode = 1;
    } catch (error: unknown) {
      report(error);
    }
  },
});

const askCommand = defineCommand({
  meta: { name: "ask", description: "Ask a person and wait for the answer (use - to read the question from stdin)" },
  args: {
    question: { type: "positional", required: true, description: "The question" },
    approve: { type: "boolean", required: false, default: false, description: "Ask for an approval instead of an answer" },
    options: { type: "string", required: false, description: "Comma-separated answer options (up to 8)" },
  },
  async run({ args }) {
    try {
      const options = typeof args.options === "string" && args.options ? args.options.split(",").map((option) => option.trim()).filter(Boolean) : [];
      await postFactoryLocal("ask", { kind: args.approve ? "approve" : "answer", prompt: await textArg(args.question), options });
      console.log("Question sent. The answer arrives as a message in this session.");
    } catch (error: unknown) {
      report(error);
    }
  },
});

const replyCommand = defineCommand({
  meta: { name: "reply", description: "Answer people in the run's thread (use - to read the text from stdin)" },
  args: {
    text: { type: "positional", required: true, description: "The reply" },
    "reply-to": { type: "string", required: false, description: "The msg_… id this answers" },
  },
  async run({ args }) {
    try {
      const replyTo = typeof args["reply-to"] === "string" && args["reply-to"] ? { replyTo: args["reply-to"] } : {};
      await postFactoryLocal("reply", { body: await textArg(args.text), ...replyTo });
      console.log("Reply sent.");
    } catch (error: unknown) {
      report(error);
    }
  },
});

const evidenceCommand = defineCommand({
  meta: { name: "evidence", description: "Attach a file from the stage folder to the run (screenshot, log)" },
  args: {
    path: { type: "positional", required: true, description: "Path relative to the stage folder" },
    kind: { type: "string", required: false, default: "file", description: "screenshot | log | file" },
    caption: { type: "string", required: false, description: "A short caption" },
  },
  async run({ args }) {
    try {
      await postFactoryLocal("evidence", { path: args.path, kind: args.kind, ...(args.caption ? { caption: args.caption } : {}) });
      console.log("Evidence attached.");
    } catch (error: unknown) {
      report(error);
    }
  },
});

export const factoryCommand = defineCommand({
  meta: { name: "factory", description: "Software factory stage commands (inside a factory stage tab)" },
  subCommands: { done: doneCommand, ask: askCommand, reply: replyCommand, evidence: evidenceCommand },
});
