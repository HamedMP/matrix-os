/**
 * `matrix-factory` CLI routes on an employee gateway (spec 2730 "Auth matrix":
 * `/api/factory/local/*`). Gateway auth admits them only with the local
 * terminal-agent token from a direct loopback caller; on top of that every
 * call carries the stage's own token (written into its stage folder, owner
 * only), names the stage run, and comes from the stage's own tab: the caller's
 * terminal identity must resolve to the tab labelled `factory_stage_run` with
 * that stage run. A call binds to exactly the active stage and its agent.
 */
import { timingSafeEqual } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  FACTORY_LIMITS, FACTORY_LOCAL_API_BASE, FactoryLocalAskBodySchema, FactoryLocalDoneBodySchema,
  FactoryLocalEvidenceBodySchema, FactoryLocalReplyBodySchema, factoryErrorBody, type FactoryErrorCode, type StageEventBody,
} from "@matrix-os/contracts/factory";
import { parseFindingsFile } from "../../findings-parser.js";
import { reviewRoundPath } from "../review-executor/executor.js";
import { TerminalCallerSchema, type TerminalCaller } from "../../terminal-agent/agents.js";
import { readStageResult } from "./completion.js";
import type { ActiveStage, ActiveStages } from "./stage-runtime.js";

/** The header carrying the stage token; the CLI reads the token from `$MATRIX_FACTORY_STAGE_DIR/.token`. */
export const FACTORY_STAGE_TOKEN_HEADER = "x-matrix-factory-stage-token";
/** The caller's zellij session and pane (`ZELLIJ_SESSION_NAME`, `ZELLIJ_PANE_ID`), resolved to its terminal tab. */
export const FACTORY_CALLER_SESSION_HEADER = "x-matrix-terminal-session";
export const FACTORY_CALLER_PANE_HEADER = "x-matrix-terminal-pane";
const EVIDENCE_MAX_BYTES = 5 * 1024 * 1024;

function tokensMatch(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createFactoryLocalRoutes(options: {
  active: ActiveStages;
  emit: (stageRunId: string, event: StageEventBody) => Promise<void>;
  /** The review round the active stage writes (`.matrix/review-round-N.md`), for `done` checks. */
  reviewRound: (stageRunId: string) => number | null;
  /** The active stage's working folder (the worktree root). */
  cwd: (stageRunId: string) => string | null;
  /** The `factory_stage_run` label of the caller's tab (terminal caller resolution); null outside a stage tab. */
  callerStageRun: (caller: TerminalCaller) => Promise<string | null>;
  log?: (message: string, error?: unknown) => void;
}): Hono {
  const log = options.log ?? ((message: string, error?: unknown) => console.warn(`[factory-local] ${message}`, error instanceof Error ? error.name : ""));
  const app = new Hono();
  const limit = bodyLimit({ maxSize: FACTORY_LIMITS.defaultBodyLimitBytes, onError: (c) => c.json(factoryErrorBody("payload_too_large"), 413) });
  const fail = (c: Context, code: FactoryErrorCode, status: 400 | 403 | 404 | 409 | 500) => c.json(factoryErrorBody(code), status);

  async function bound<T extends { stageRunId: string }>(c: Context, schema: z.ZodType<T>): Promise<{ stage: ActiveStage; body: T } | Response> {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return fail(c, "invalid_request", 400);
      throw error;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return fail(c, "invalid_request", 400);
    const stage = options.active.get(parsed.data.stageRunId);
    const presented = c.req.header(FACTORY_STAGE_TOKEN_HEADER) ?? "";
    if (!stage || !presented || !tokensMatch(presented, stage.token)) return fail(c, "forbidden", 403);
    const caller = TerminalCallerSchema.safeParse({
      sessionName: c.req.header(FACTORY_CALLER_SESSION_HEADER), paneId: c.req.header(FACTORY_CALLER_PANE_HEADER),
    });
    if (!caller.success || await options.callerStageRun(caller.data) !== stage.stageRunId) return fail(c, "forbidden", 403);
    return { stage, body: parsed.data };
  }

  const handle = (run: (c: Context) => Promise<Response>) => async (c: Context) => {
    try {
      return await run(c);
    } catch (error: unknown) {
      log("local factory route failed", error);
      return fail(c, "internal_error", 500);
    }
  };

  app.post(`${FACTORY_LOCAL_API_BASE}/done`, limit, handle(async (c) => {
    const bind = await bound(c, FactoryLocalDoneBodySchema);
    if (bind instanceof Response) return bind;
    const { stage } = bind;
    const checked = await readStageResult(stage.stageDir, stage.output);
    if (!checked.ok) return c.json({ accepted: false, problems: checked.problems });
    if (stage.output === "findings") {
      const round = options.reviewRound(stage.stageRunId) ?? 1;
      const cwd = options.cwd(stage.stageRunId);
      const file = cwd ? join(cwd, reviewRoundPath(round)) : null;
      const info = file ? await lstat(file).catch((error: unknown) => {
        if ((error as { code?: unknown }).code === "ENOENT") return null;
        throw error;
      }) : null;
      if (!file || !info) return c.json({ accepted: false, problems: [`${reviewRoundPath(round)}: missing`] });
      if (!info.isFile() || info.isSymbolicLink() || info.size > 256 * 1024) return c.json({ accepted: false, problems: [`${reviewRoundPath(round)}: must be a regular file of at most 256 KiB`] });
      const parse = await parseFindingsFile(file);
      if (!parse.ok) return c.json({ accepted: false, problems: [`${reviewRoundPath(round)}: ${parse.error.code}`] });
    }
    stage.monitor.complete(checked.value);
    return c.json({ accepted: true, problems: [] });
  }));

  app.post(`${FACTORY_LOCAL_API_BASE}/ask`, limit, handle(async (c) => {
    const bind = await bound(c, FactoryLocalAskBodySchema);
    if (bind instanceof Response) return bind;
    const { stage, body } = bind;
    await options.emit(stage.stageRunId, { kind: "ask", questionKind: body.kind, prompt: body.prompt, options: body.options });
    // Wait for a person: no nudges or stall while the question is open. The next typed message resumes the watch.
    stage.monitor.setWaiting(true);
    return c.json({ ok: true });
  }));

  app.post(`${FACTORY_LOCAL_API_BASE}/reply`, limit, handle(async (c) => {
    const bind = await bound(c, FactoryLocalReplyBodySchema);
    if (bind instanceof Response) return bind;
    const { stage, body } = bind;
    await options.emit(stage.stageRunId, { kind: "reply", body: body.body, replyTo: body.replyTo ?? null });
    return c.json({ ok: true });
  }));

  app.post(`${FACTORY_LOCAL_API_BASE}/evidence`, limit, handle(async (c) => {
    const bind = await bound(c, FactoryLocalEvidenceBodySchema);
    if (bind instanceof Response) return bind;
    const { stage, body } = bind;
    let info;
    let real: string;
    try {
      info = await lstat(join(stage.stageDir, body.path));
      real = await realpath(join(stage.stageDir, body.path));
    } catch (error: unknown) {
      if ((error as { code?: unknown }).code === "ENOENT") return fail(c, "not_found", 404);
      throw error;
    }
    // No symlinked file or folder may lead outside the stage folder.
    const root = await realpath(stage.stageDir);
    if (!real.startsWith(`${root}/`) || !info.isFile() || info.isSymbolicLink() || info.size > EVIDENCE_MAX_BYTES) return fail(c, "invalid_request", 400);
    const caption = body.caption ? `: ${body.caption.replace(/[\r\n]+/g, " ")}` : "";
    await options.emit(stage.stageRunId, { kind: "progress", summary: `Evidence (${body.kind}) ${body.path}${caption}`.slice(0, 2000) });
    return c.json({ ok: true });
  }));

  return app;
}
