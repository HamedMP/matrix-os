import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  CreateProgrammeRequestSchema,
  ProgrammeIdSchema,
  ProgrammeRabbitRoleSchema,
  UpdateProgrammeRequestSchema,
  type DiscoveryStatus,
} from "@matrix-os/contracts/discovery";
import { DiscoveryError } from "../errors.js";
import { listDiscoveryEvents } from "../events.js";
import { discoveryEnabled, DISCOVERY_FLAGS, type DiscoveryFeatureGate } from "../feature-gate.js";
import type { OverviewService } from "../overview-service.js";
import { requireAdmin, type DiscoveryPrincipalResolver } from "../principal.js";
import type { DiscoveryHost, ProgrammeService } from "../programme-service.js";
import type { DiscoveryDb } from "../database.js";
import type { InterviewService } from "../interview-service.js";
import { registerInterviewRoutes, type VoicePersonasPort } from "./interviews.js";
import { registerSessionRoutes } from "./sessions.js";
import type { SessionService } from "../session-service.js";
import type { AnalysisService } from "../analysis-service.js";
import type { DiscoveryPublicLinksPort } from "../public-links.js";
import type { PrivacyService } from "../privacy-service.js";
import { registerPrivacyRoutes } from "./privacy.js";
import { registerQuestionnaireRoutes } from "./questionnaires.js";
import { registerIdeaRoutes } from "./ideas.js";
import type { IdeaService } from "../idea-service.js";
import type { DiscoveryVoiceBridge } from "../voice-bridge.js";
import { PatternLibrary } from "../pattern-library.js";
import type { AdoptionService } from "../adoption-service.js";
import { registerAdoptionRoutes } from "./adoption.js";
import type { ReportService } from "../report-service.js";
import { registerReportRoutes } from "./reports.js";
import type { AnalyticsService } from "../analytics-service.js";
import type { QuestionnaireService } from "../questionnaire-service.js";
import type { ResponsesService } from "../responses-service.js";
import type { IntegrationsStatus } from "../integrations-status.js";
import { registerIntegrationRoutes } from "./integrations.js";

export const DISCOVERY_JSON_BODY_LIMIT = 64 * 1024;

export interface DiscoveryRouteDeps {
  db: DiscoveryDb;
  gate: DiscoveryFeatureGate;
  resolveActor: DiscoveryPrincipalResolver;
  programmes: ProgrammeService;
  overview: OverviewService;
  host: DiscoveryHost;
  rabbitsAvailable: boolean;
  interviews?: InterviewService;
  sessions?: SessionService;
  voice?: DiscoveryVoiceBridge;
  analysis?: AnalysisService;
  links?: DiscoveryPublicLinksPort | null;
  privacy?: PrivacyService;
  questionnaires?: QuestionnaireService;
  responses?: ResponsesService;
  integrations?: IntegrationsStatus;
  ideas?: IdeaService;
  analytics?: AnalyticsService;
  adoption?: AdoptionService;
  reports?: ReportService;
  personas?: VoicePersonasPort;
  warn?: (event: string, error: unknown) => void;
}

const ListQuerySchema = z.strictObject({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const EventsQuerySchema = z.strictObject({
  after: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(200),
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new DiscoveryError("invalid_request");
  return result.data;
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (error: unknown) {
    if (error instanceof SyntaxError) throw new DiscoveryError("invalid_request");
    throw error;
  }
}

export function discoveryErrorResponse(c: Context, error: unknown, warn: (event: string, error: unknown) => void) {
  if (error instanceof DiscoveryError) {
    const body: Record<string, unknown> = { error: error.code };
    if (error.code === "revision_conflict" && error.details?.current) body.current = error.details.current;
    return c.json(body, error.status as 400);
  }
  warn("discovery_route_failed", error);
  return c.json({ error: "server_error" }, 500);
}

/** Admin and member routes under `/api/discovery`. A closed gate answers 503 `unavailable` (2773 F1). */
export function createDiscoveryRoutes(deps: DiscoveryRouteDeps): Hono {
  const app = new Hono();
  const warn = deps.warn ?? ((event: string, error: unknown) => console.warn(`[discovery] ${event}`, error instanceof Error ? error.name : "UnknownError"));
  const tooLarge = (c: Context) => c.json({ error: "payload_too_large" }, 413);
  const jsonLimit = bodyLimit({ maxSize: DISCOVERY_JSON_BODY_LIMIT, onError: tooLarge });

  app.use("*", async (c, next) => {
    if (!(await discoveryEnabled(deps.gate))) return c.json({ error: "unavailable" }, 503);
    await next();
  });
  app.onError((error, c) => discoveryErrorResponse(c, error, warn));

  app.get("/status", async (c) => {
    const actor = deps.resolveActor(c);
    const degraded: DiscoveryStatus["degraded"] = [];
    if (!deps.rabbitsAvailable) degraded.push("rabbits_off");
    const [voice, capture, links] = await Promise.all([
      deps.gate.isEnabled(DISCOVERY_FLAGS.voice),
      deps.gate.isEnabled(DISCOVERY_FLAGS.capture),
      deps.gate.isEnabled(DISCOVERY_FLAGS.publicLinks),
    ]);
    if (!voice) degraded.push("voice_off");
    if (!capture) degraded.push("capture_off");
    if (!links) degraded.push("public_links_off");
    const status: DiscoveryStatus = { enabled: true, role: actor.role, host: deps.host, degraded, counts: await deps.overview.counts() };
    return c.json(status);
  });

  const AnalyticsQuerySchema = z.strictObject({ programmeId: ProgrammeIdSchema.optional(), weeks: z.coerce.number().int().min(1).max(26).optional() });
  app.get("/analytics/interviews", async (c) => {
    requireAdmin(deps.resolveActor(c));
    if (!deps.analytics) throw new DiscoveryError("unavailable");
    const query = parse(AnalyticsQuerySchema, c.req.query());
    return c.json(await deps.analytics.interviews(query.programmeId ?? null, query.weeks));
  });
  app.get("/analytics/interviews.csv", async (c) => {
    requireAdmin(deps.resolveActor(c));
    if (!deps.analytics) throw new DiscoveryError("unavailable");
    const query = parse(AnalyticsQuerySchema, c.req.query());
    return c.body(await deps.analytics.interviewsCsv(query.programmeId ?? null, query.weeks), 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="interview-analytics.csv"' });
  });

  app.get("/programmes", async (c) => {
    deps.resolveActor(c);
    const query = parse(ListQuerySchema, c.req.query());
    return c.json(await deps.programmes.list(query.cursor, query.limit));
  });

  app.post("/programmes", jsonLimit, async (c) => {
    const actor = requireAdmin(deps.resolveActor(c));
    const body = parse(CreateProgrammeRequestSchema, await readJson(c));
    return c.json(await deps.programmes.create(actor.actorId, body), 201);
  });

  app.get("/programmes/:pid", async (c) => {
    deps.resolveActor(c);
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    return c.json(await deps.programmes.get(pid));
  });

  app.patch("/programmes/:pid", jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    const body = parse(UpdateProgrammeRequestSchema, await readJson(c));
    return c.json(await deps.programmes.update(pid, body));
  });

  app.post("/programmes/:pid/rabbits/:role/retry-hatch", jsonLimit, async (c) => {
    requireAdmin(deps.resolveActor(c));
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    const role = parse(ProgrammeRabbitRoleSchema, c.req.param("role"));
    return c.json(await deps.programmes.retryHatch(pid, role));
  });

  app.get("/programmes/:pid/overview", async (c) => {
    deps.resolveActor(c);
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    return c.json(await deps.overview.overview(pid));
  });

  app.get("/programmes/:pid/events", async (c) => {
    deps.resolveActor(c);
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    const query = parse(EventsQuerySchema, c.req.query());
    await deps.programmes.getRow(pid);
    return c.json(await listDiscoveryEvents(deps.db, pid, query.after, query.limit));
  });

  const privacy = deps.privacy;
  if (privacy && deps.integrations) registerIntegrationRoutes(app, { status: deps.integrations, privacy, resolveActor: deps.resolveActor, jsonLimit, ...(deps.personas ? { personas: deps.personas } : {}) });

  if (deps.interviews) {
    registerInterviewRoutes(app, { interviews: deps.interviews, programmes: deps.programmes, resolveActor: deps.resolveActor, jsonLimit, links: deps.links ?? null, ...(deps.personas ? { personas: deps.personas } : {}), ...(privacy ? { emailCodes: async () => (await privacy.settings()).emailCodesForOutsiders } : {}) });
  }

  if (deps.reports) registerReportRoutes(app, { reports: deps.reports, programmes: deps.programmes, resolveActor: deps.resolveActor, jsonLimit });
  if (deps.adoption) registerAdoptionRoutes(app, { adoption: deps.adoption, programmes: deps.programmes, resolveActor: deps.resolveActor, jsonLimit });
  if (deps.ideas) registerIdeaRoutes(app, { ideas: deps.ideas, patterns: new PatternLibrary(deps.db), programmes: deps.programmes, resolveActor: deps.resolveActor, jsonLimit });
  if (deps.questionnaires) registerQuestionnaireRoutes(app, { questionnaires: deps.questionnaires, ...(deps.responses ? { responses: deps.responses } : {}), programmes: deps.programmes, resolveActor: deps.resolveActor, jsonLimit });
  if (deps.privacy) registerPrivacyRoutes(app, { privacy: deps.privacy, programmes: deps.programmes, resolveActor: deps.resolveActor, jsonLimit });
  if (deps.sessions) registerSessionRoutes(app, { sessions: deps.sessions, programmes: deps.programmes, resolveActor: deps.resolveActor, jsonLimit, ...(deps.analysis ? { analysis: deps.analysis } : {}), ...(deps.voice ? { voice: deps.voice } : {}) });

  return app;
}
