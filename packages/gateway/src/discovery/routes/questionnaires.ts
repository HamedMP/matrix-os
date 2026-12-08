import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod/v4";
import {
  ProgrammeIdSchema,
  QuestionnaireBreakdownQuerySchema,
  QuestionnaireDraftSchema,
  QuestionnaireIdSchema,
  QuestionnaireInviteBatchSchema,
  QuestionnaireRemindRequestSchema,
  SaveAnswerRequestSchema,
  SubmitQuestionnaireRequestSchema,
} from "@matrix-os/contracts/discovery";
import type { ResponsesService } from "../responses-service.js";
import { DiscoveryError } from "../errors.js";
import { requireAdmin, type DiscoveryPrincipalResolver } from "../principal.js";
import type { ProgrammeService } from "../programme-service.js";
import type { QuestionnaireService } from "../questionnaire-service.js";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new DiscoveryError("invalid_request");
  return result.data;
}

async function body(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (error: unknown) {
    if (error instanceof SyntaxError) throw new DiscoveryError("invalid_request");
    throw error;
  }
}

const CreateSchema = z.union([z.strictObject({ templateId: z.string().regex(/^[a-z0-9-]{1,40}$/) }), z.strictObject({ draft: QuestionnaireDraftSchema })]);
const UpdateSchema = z.strictObject({ baseRevision: z.number().int().positive(), draft: QuestionnaireDraftSchema, status: z.enum(["published", "closed"]).optional() });

/** Questionnaires (spec 2790 R14–R16). Members answer their own; admins see aggregates. */
export function registerQuestionnaireRoutes(app: Hono, deps: { questionnaires: QuestionnaireService; responses?: ResponsesService; programmes: ProgrammeService; resolveActor: DiscoveryPrincipalResolver; jsonLimit: MiddlewareHandler }): void {
  const ids = async (c: Context, withQuestionnaire: boolean) => {
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    await deps.programmes.getRow(pid);
    return { pid, qid: withQuestionnaire ? parse(QuestionnaireIdSchema, c.req.param("qid")) : "" };
  };
  const member = (c: Context) => {
    const actor = deps.resolveActor(c);
    if (actor.actorId.startsWith("participant:")) throw new DiscoveryError("forbidden");
    return actor;
  };

  app.get("/questionnaire-templates", (c) => {
    deps.resolveActor(c);
    return c.json({ items: deps.questionnaires.templates() });
  });

  app.get("/programmes/:pid/questionnaires", async (c) => {
    const actor = deps.resolveActor(c);
    const { pid } = await ids(c, false);
    const items = await deps.questionnaires.list(pid);
    return c.json({ items: actor.role === "admin" ? items : items.filter((q) => q.status === "published"), nextCursor: null });
  });

  app.post("/programmes/:pid/questionnaires", deps.jsonLimit, async (c) => {
    const actor = requireAdmin(deps.resolveActor(c));
    const { pid } = await ids(c, false);
    const request = parse(CreateSchema, await body(c));
    return c.json(await deps.questionnaires.create(pid, actor.actorId, request), 201);
  });

  app.put("/programmes/:pid/questionnaires/:qid", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, qid } = await ids(c, true);
    const request = parse(UpdateSchema, await body(c));
    return c.json(await deps.questionnaires.update(pid, qid, request.baseRevision, request.draft, request.status));
  });

  app.get("/programmes/:pid/questionnaires/:qid/responses", async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, qid } = await ids(c, true);
    return c.json(await deps.questionnaires.responses(pid, qid));
  });

  app.get("/programmes/:pid/questionnaires/:qid/responses.csv", async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, qid } = await ids(c, true);
    const csv = await deps.questionnaires.csv(pid, qid);
    return c.body(csv, 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="responses-${qid}.csv"` });
  });

  app.get("/programmes/:pid/questionnaires/:qid/mine", async (c) => {
    const actor = member(c);
    const { pid, qid } = await ids(c, true);
    return c.json(await deps.questionnaires.mine(pid, qid, actor.actorId));
  });

  app.put("/programmes/:pid/questionnaires/:qid/answers", deps.jsonLimit, async (c) => {
    const actor = member(c);
    const { pid, qid } = await ids(c, true);
    const request = parse(SaveAnswerRequestSchema, await body(c));
    await deps.questionnaires.saveAnswer(pid, qid, actor.actorId, "Member", request.questionId, request.answer);
    return c.json({ ok: true });
  });

  app.post("/programmes/:pid/questionnaires/:qid/submit", deps.jsonLimit, async (c) => {
    const actor = member(c);
    const { pid, qid } = await ids(c, true);
    const request = parse(SubmitQuestionnaireRequestSchema, await body(c));
    await deps.questionnaires.submit(pid, qid, actor.actorId, request.showName);
    return c.json({ ok: true });
  });

  const responses = deps.responses;
  if (!responses) return;

  app.get("/programmes/:pid/questionnaires/:qid/people", async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, qid } = await ids(c, true);
    return c.json(await responses.people(pid, qid));
  });

  app.get("/programmes/:pid/questionnaires/:qid/responses/breakdown", async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, qid } = await ids(c, true);
    const query = parse(QuestionnaireBreakdownQuerySchema, c.req.query());
    return c.json(await responses.breakdown(pid, qid, query.by));
  });

  app.post("/programmes/:pid/questionnaires/:qid/invitations", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, qid } = await ids(c, true);
    const batch = parse(QuestionnaireInviteBatchSchema, await body(c));
    return c.json(await responses.invite(pid, qid, batch), 201);
  });

  app.post("/programmes/:pid/questionnaires/:qid/invitations/remind", deps.jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const { pid, qid } = await ids(c, true);
    const request = parse(QuestionnaireRemindRequestSchema, await body(c));
    return c.json(await responses.remind(pid, qid, request.invitationIds));
  });
}
