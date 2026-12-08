import { Hono } from "hono";
import type { Context } from "hono";
import type { Kysely } from "kysely";
import type { DiscoveryDb } from "../discovery/database.js";
import { runDiscoveryMigrations } from "../discovery/database.js";
import { pruneDiscoveryEvents } from "../discovery/events.js";
import { createEnvDiscoveryFeatureGate, createPortedDiscoveryFeatureGate, FEATURE_GATE_PORT, type DiscoveryFeatureGate } from "../discovery/feature-gate.js";
import { OverviewService, type OverviewSources } from "../discovery/overview-service.js";
import { createOwnerPrincipalResolver, type DiscoveryPrincipalResolver } from "../discovery/principal.js";
import { ProgrammeService, type DiscoveryRabbitsPort } from "../discovery/programme-service.js";
import { createDiscoveryRoutes } from "../discovery/routes/programmes.js";
import { InterviewService, type DiscoveryInboxPort, type DiscoveryMailerPort } from "../discovery/interview-service.js";
import { loadOrCreateDiscoveryHostKey, type DiscoveryHostKey } from "../discovery/host-key.js";
import type { VoicePersonasPort } from "../discovery/routes/interviews.js";
import { DiscoveryError } from "../discovery/errors.js";
import { SessionService } from "../discovery/session-service.js";
import { PrivacyService } from "../discovery/privacy-service.js";
import { QuestionnaireService } from "../discovery/questionnaire-service.js";
import { ResponsesService, type QuestionnaireDeliveryPort } from "../discovery/responses-service.js";
import { IntegrationsStatus, type DiscoveryIntegrationsPort, type DiscoverySlackAvailablePort, type DiscoverySsoPort } from "../discovery/integrations-status.js";
import { IdeaService } from "../discovery/idea-service.js";
import { AnalyticsService } from "../discovery/analytics-service.js";
import { AdoptionService } from "../discovery/adoption-service.js";
import { ReportService } from "../discovery/report-service.js";
import { createRespondentRelayRoutes } from "../discovery/routes/respondent.js";
import { createPlatformPublicLinks, type DiscoveryPublicLinksPort } from "../discovery/public-links.js";
import { discoveryEnabled as relayGateOpen } from "../discovery/feature-gate.js";
import { AnalysisService, type DiscoveryAnalysisPort } from "../discovery/analysis-service.js";
import type { RequestPrincipal } from "../request-principal.js";
import type { StudioV2ModuleContext, StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { DiscoveryVoiceBridge, VOICE_INTERVIEW_PORT, type DiscoveryVoicePort } from "../discovery/voice-bridge.js";

export const DISCOVERY_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

export interface StartDiscoveryOptions {
  /** Owner Postgres. Null when the gateway runs without it: every route then answers 503. */
  kysely: Kysely<any> | null;
  /** The host computer's owner id (programme rows are scoped to it). */
  ownerId: string;
  /** Owner ids that administer Discover on this host (WS-11 replaces this). */
  ownerIds?: readonly string[];
  /** "Runs on <computer>" label. */
  hostLabel: string;
  gate?: DiscoveryFeatureGate;
  rabbits?: DiscoveryRabbitsPort | null;
  sources?: OverviewSources;
  /** `$MATRIX_HOME`: holds the host key and Discover files. Without it, email invites answer 503. */
  homePath?: string;
  hostKey?: DiscoveryHostKey;
  inbox?: DiscoveryInboxPort | null;
  mailer?: DiscoveryMailerPort | null;
  personas?: VoicePersonasPort;
  /** Questionnaire invites and reminders (R16); absent means they are recorded but reported as not delivered. */
  questionnaireDelivery?: QuestionnaireDeliveryPort | null;
  /** R38 status sources; each absent one degrades (connectors "missing", SSO "unknown", no Slack row). */
  integrations?: DiscoveryIntegrationsPort | null;
  sso?: DiscoverySsoPort | null;
  slackAvailable?: DiscoverySlackAvailablePort | null;
  /** Ledger's analysis (WS-6 `rabbits.tasks.run`); absent means jobs wait visibly. */
  analysis?: DiscoveryAnalysisPort | null;
  /** Job worker poll interval; 0 disables the timer (tests call `analysis.tick()`). */
  workerIntervalMs?: number;
  /** This machine's runtime token (`MATRIX_SYNC_RUNTIME_TOKEN`), which the platform relay signs with. */
  relaySecret?: string;
  /** A4: the voice module's interview port, read at request time. Absent or null: voice_unavailable. */
  voicePort?: () => DiscoveryVoicePort | null;
  /** Public interview links (A3); defaults to the platform index when its URL, handle and token are known. */
  links?: DiscoveryPublicLinksPort | null;
  platform?: { url?: string; handle?: string; runtimeSlot?: string };
  getPrincipal?: (c: Context) => RequestPrincipal | null;
  resolveActor?: DiscoveryPrincipalResolver;
  now?: () => Date;
  sweepIntervalMs?: number;
  warn?: (event: string, error: unknown) => void;
}

export interface DiscoveryRuntime {
  routes: Hono;
  /** `/api/internal/discovery/respondent`, the signed platform relay for public links (mount at the root). */
  relayRoutes: Hono;
  /** Null in the degraded (no database) state. */
  programmes: ProgrammeService | null;
  interviews: InterviewService | null;
  analysis: AnalysisService | null;
  close(): Promise<void>;
}

const coarseWarn = (event: string, error: unknown) => console.warn(`[discovery] ${event}`, error instanceof Error ? error.name : "UnknownError");

/** Root-mounted, so it must claim only the relay path, never the rest of the gateway. */
function unavailableRelay(): Hono {
  const app = new Hono();
  app.all("/api/internal/discovery/*", (c) => c.json({ error: "unavailable" }, 503));
  return app;
}

function unavailableRoutes(): Hono {
  const app = new Hono();
  app.all("*", (c) => c.json({ error: "unavailable" }, 503));
  return app;
}

/**
 * Composes Discover for the gateway (spec 2790 "Integration wiring"). Every
 * dependency is injected; a missing database selects the degraded 503 state
 * instead of failing gateway startup. Migrations run before routes mount, then
 * the hourly retention sweeper starts. `close()` stops timers and must run
 * before the owner pool closes.
 */
export async function startDiscovery(options: StartDiscoveryOptions): Promise<DiscoveryRuntime> {
  const warn = options.warn ?? coarseWarn;
  if (!options.ownerId) throw new Error("startDiscovery requires ownerId");
  if (!options.kysely) return { routes: unavailableRoutes(), relayRoutes: unavailableRelay(), programmes: null, interviews: null, analysis: null, close: async () => undefined };

  const db = options.kysely as unknown as DiscoveryDb;
  try {
    await runDiscoveryMigrations(db);
  } catch (error: unknown) {
    warn("discovery_migration_failed", error);
    return { routes: unavailableRoutes(), relayRoutes: unavailableRelay(), programmes: null, interviews: null, analysis: null, close: async () => undefined };
  }

  const now = options.now ?? (() => new Date());
  const gate = options.gate ?? createEnvDiscoveryFeatureGate();
  const host = { kind: "creator_computer" as const, label: options.hostLabel };
  const programmes = new ProgrammeService({ db, ownerId: options.ownerId, host, rabbits: options.rabbits ?? null, now, warn });
  let hostKey: Promise<DiscoveryHostKey> | null = options.hostKey ? Promise.resolve(options.hostKey) : null;
  const loadHostKey = () => {
    if (!hostKey) {
      if (!options.homePath) return Promise.reject(new DiscoveryError("unavailable"));
      hostKey = loadOrCreateDiscoveryHostKey(options.homePath).catch((error: unknown) => {
        hostKey = null;
        warn("discovery_host_key_failed", error);
        throw new DiscoveryError("unavailable");
      });
    }
    return hostKey;
  };
  const interviews = new InterviewService({ db, hostKey: loadHostKey, inbox: options.inbox ?? null, mailer: options.mailer ?? null, now, warn });
  const sessions = new SessionService({ db, interviews, now });
  const analysis = new AnalysisService({ db, interviews, analysis: options.analysis ?? null, now, warn });
  const questionnaires = new QuestionnaireService(db, now);
  const responses = new ResponsesService({ db, hostKey: loadHostKey, delivery: options.questionnaireDelivery ?? null, now, warn });
  const integrations = new IntegrationsStatus({ integrations: options.integrations ?? null, sso: options.sso ?? null, slackAvailable: options.slackAvailable ?? null, warn });
  const ideas = new IdeaService(db, now);
  const analytics = new AnalyticsService(db, options.ownerId, now);
  const adoption = new AdoptionService(db, interviews, undefined, now);
  const voice = options.voicePort ? new DiscoveryVoiceBridge(options.voicePort, sessions, warn) : null;
  const privacy = new PrivacyService({ db, ownerId: options.ownerId, analysis, dataLocation: `On ${options.hostLabel}, in its Matrix database`, now });
  analysis.setRevealedNames((interviewId) => privacy.revealed(interviewId));
  if (options.workerIntervalMs !== 0) await analysis.start(options.workerIntervalMs ?? 5_000);
  const overview = new OverviewService(programmes, {
    interviews: (pid) => interviews.coverage(pid),
    responses: (pid) => questionnaires.responseCounts(pid),
    opportunities: (pid) => ideas.overview(pid),
    counts: async () => {
      const active = await programmes.activeIds();
      return { interviews: await interviews.countAll(active), questionnaires: await questionnaires.countAll(active), opportunities: await ideas.countAll(active) };
    },
    ...options.sources,
  }, now);
  const reports = new ReportService(db, overview, adoption, now);
  const resolveActor =
    options.resolveActor ?? createOwnerPrincipalResolver({ ownerIds: options.ownerIds ?? [], ...(options.getPrincipal ? { getPrincipal: options.getPrincipal } : {}) });
  const routes = createDiscoveryRoutes({
    db,
    gate,
    resolveActor,
    programmes,
    overview,
    host,
    rabbitsAvailable: Boolean(options.rabbits),
    interviews,
    sessions,
    analysis,
    privacy,
    questionnaires,
    responses,
    integrations,
    ideas,
    analytics,
    adoption,
    reports,
    ...(voice ? { voice } : {}),
    links: options.links !== undefined ? options.links : options.platform?.url && options.platform.handle && options.relaySecret
      ? createPlatformPublicLinks({ platformUrl: options.platform.url, token: options.relaySecret, handle: options.platform.handle, ...(options.platform.runtimeSlot ? { runtimeSlot: options.platform.runtimeSlot } : {}) })
      : null,
    ...(options.personas ? { personas: options.personas } : {}),
    warn,
  });

  const relayRoutes = new Hono();
  relayRoutes.use("/api/internal/discovery/*", async (c, next) => {
    if (!(await relayGateOpen(gate))) return c.json({ error: "unavailable" }, 503);
    await next();
  });
  relayRoutes.route("/", createRespondentRelayRoutes({ db, sessions, interviews, privacy, hostKey: loadHostKey, secret: options.relaySecret, warn, ...(options.now ? { now: () => options.now!().getTime() } : {}) }));

  let sweeping: Promise<unknown> | null = null;
  const timer = setInterval(() => {
    if (sweeping) return;
    // Each part reports its own failure, and the guard stays until both have settled:
    // a failed prune must not start a second sweep on top of one still running.
    sweeping = Promise.allSettled([
      pruneDiscoveryEvents(db, now()).catch((error: unknown) => warn("discovery_event_prune_failed", error)),
      sessions.sweepExpired(now()).catch((error: unknown) => warn("discovery_session_sweep_failed", error)),
    ]).finally(() => {
      sweeping = null;
    });
  }, options.sweepIntervalMs ?? DISCOVERY_SWEEP_INTERVAL_MS);
  timer.unref?.();

  let closed = false;
  return {
    routes,
    relayRoutes,
    programmes,
    interviews,
    analysis,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      voice?.close();
      await analysis.close();
      if (sweeping) await sweeping;
    },
  };
}

/**
 * Discover's entry in the Studio v2 composer (program D18): mounts `/api/discovery`
 * and the signed relay path, and closes the worker and sweeper on shutdown, before
 * the owner pool closes (modules close in reverse start order).
 */
export async function startDiscoveryStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const discovery = await startDiscovery({
    kysely: ctx.kysely,
    ownerId: ctx.ownerId ?? "default",
    ownerIds: ctx.ownerIds,
    hostLabel: ctx.handle ?? "this computer",
    homePath: ctx.homePath,
    gate: createPortedDiscoveryFeatureGate(() => ctx.ports.get(FEATURE_GATE_PORT), createEnvDiscoveryFeatureGate(ctx.env)),
    getPrincipal: (c) => ctx.optionalPrincipal(c),
    voicePort: () => ctx.ports.get(VOICE_INTERVIEW_PORT),
    ...(ctx.env.MATRIX_SYNC_RUNTIME_TOKEN ? { relaySecret: ctx.env.MATRIX_SYNC_RUNTIME_TOKEN } : {}),
    platform: {
      ...(ctx.env.PLATFORM_INTERNAL_URL ? { url: ctx.env.PLATFORM_INTERNAL_URL } : {}),
      ...(ctx.handle ? { handle: ctx.handle } : {}),
      ...(ctx.env.MATRIX_RUNTIME_SLOT ? { runtimeSlot: ctx.env.MATRIX_RUNTIME_SLOT } : {}),
    },
  });
  ctx.app.route("/api/discovery", discovery.routes);
  ctx.app.route("/", discovery.relayRoutes);
  return { close: () => discovery.close() };
}
