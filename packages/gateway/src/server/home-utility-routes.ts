/** Register owner home utility routes after canonical bridge and history routes. */
import { existsSync, readFileSync } from "node:fs";
import { mkdir as mkdirAsync, writeFile as writeFileAsync } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createTask, getTask, listTasks, loadHandle } from "@matrix-os/kernel";
import type { CanvasService } from "../canvas/service.js";
import type { ChannelManager } from "../channels/manager.js";
import type { ConversationStore } from "../conversations.js";
import type { CronService } from "../cron/service.js";
import { registerCronRunRoutes, toCronRun, type CronRunsAccess } from "../cron/run-routes.js";
import { CreateCronJobBodySchema, CronJobIdSchema, PatchCronJobBodySchema, agentCronScheduleAllowed } from "../cron/schemas.js";
import type { CronJob } from "../cron/types.js";
import type { Dispatcher } from "../dispatcher.js";
import type { InteractionLogger } from "../logger.js";
import { isRequestPrincipalError, mapRequestPrincipalError, requireRequestPrincipal } from "../request-principal.js";
import type { AppRemoval } from "../app-os/grant-store.js";
import { registerAppManagementRoutes } from "./app-management-routes.js";
import type { ServerMessage } from "./types.js";

export interface HomeUtilityRouteOptions {
  app: Hono;
  homePath: string;
  conversations: ConversationStore;
  canvasService: CanvasService | null;
  dispatcher: Dispatcher;
  cronService: CronService;
  channelManager: ChannelManager;
  interactionLogger: InteractionLogger;
  broadcast(message: ServerMessage): void;
  logBestEffortFailure(context: string, error: unknown): void;
  appRemoval?: AppRemoval;
  /** Cron run history and run-now (spec 2796); absent without an owner database. */
  cronRuns?: CronRunsAccess;
  runningVersion?: string;
  /** The owner database's app registry (null without one); the Matrix Store creates app tables through it. */
  appRegistry?: Parameters<typeof registerAppManagementRoutes>[1]["appRegistry"];
  storeFeatureGate?: Parameters<typeof registerAppManagementRoutes>[1]["storeFeatureGate"];
}

/** Returns the shutdown of the app management routes (the Matrix Store), for the gateway's close path. */
export function registerHomeUtilityRoutes(options: HomeUtilityRouteOptions): { close(): Promise<void> } {
  const { app, homePath, conversations, canvasService, dispatcher, cronService,
    channelManager, interactionLogger, broadcast, logBestEffortFailure } = options;
  const conversationBodyLimit = bodyLimit({ maxSize: 4096 });
  const layoutBodyLimit = bodyLimit({ maxSize: 100_000 });
  const canvasBodyLimit = bodyLimit({ maxSize: 100_000 });
  const taskBodyLimit = bodyLimit({ maxSize: 64 * 1024 });
  const cronBodyLimit = bodyLimit({ maxSize: 64 * 1024 });
  // The module proxy streams the request body to a local module, so the limit
  // is generous, but an unbounded forward is still an unbounded forward.
  const moduleProxyBodyLimit = bodyLimit({ maxSize: 5 * 1024 * 1024 });
  app.post("/api/conversations", conversationBodyLimit, async (c) => {
    let body: { channel?: string } = {};
    try {
      body = await c.req.json<{ channel?: string }>();
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) {
        console.error("[gateway] Failed to read conversation create body:", err);
      }
    }
    const id = conversations.create(body.channel);
    return c.json({ id }, 201);
  });

  app.get("/api/conversations/:id/search", (c) => {
    const query = c.req.query("q");
    if (!query) return c.json({ error: "q parameter required" }, 400);
    const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
    const results = conversations.search(query, { limit });
    return c.json(results);
  });

  app.get("/api/layout", (c) => {
    const layoutPath = join(homePath, "system/layout.json");
    if (!existsSync(layoutPath)) {
      return c.json({});
    }
    try {
      const data = JSON.parse(readFileSync(layoutPath, "utf-8"));
      return c.json(data);
    } catch (err: unknown) {
      logBestEffortFailure("Failed to read layout", err);
      return c.json({});
    }
  });

  app.put("/api/layout", layoutBodyLimit, async (c) => {
    const body = await c.req.json<Record<string, unknown>>();
    if (!body || typeof body !== "object" || !Array.isArray(body.windows)) {
      return c.json({ error: "Invalid layout: requires windows array" }, 400);
    }
    const layoutPath = join(homePath, "system/layout.json");
    await mkdirAsync(dirname(layoutPath), { recursive: true });
    await writeFileAsync(layoutPath, JSON.stringify(body, null, 2));
    return c.json({ ok: true });
  });

  app.get("/api/canvas", async (c) => {
    if (!canvasService) {
      return c.json({ error: "Database not configured (no DATABASE_URL)" }, 503);
    }
    try {
      const userId = requireRequestPrincipal(c).userId;
      const result = await canvasService.listCanvases(userId);
      return c.json({
        legacy: true,
        canvasesEndpoint: "/api/canvases",
        canvases: result.canvases,
      });
    } catch (err: unknown) {
      if (isRequestPrincipalError(err)) {
        const mapped = mapRequestPrincipalError(err, "Canvas request failed");
        if (mapped.log) {
          console.error("[canvas] Legacy canvas route request principal misconfigured:", err.name);
        }
        return c.json(mapped.body, mapped.status);
      }
      logBestEffortFailure("Failed to read Postgres-backed canvas summaries", err);
      return c.json({ error: "Canvas request failed" }, 500);
    }
  });

  app.put("/api/canvas", canvasBodyLimit, (c) => {
    if (!canvasService) {
      return c.json({ error: "Database not configured (no DATABASE_URL)" }, 503);
    }
    return c.json({
      error: "Legacy canvas writes moved to /api/canvases",
      canvasesEndpoint: "/api/canvases",
    }, 410);
  });

  app.get("/api/theme", (c) => {
    const themePath = join(homePath, "system/theme.json");
    if (!existsSync(themePath)) {
      return c.json({ error: "No theme" }, 404);
    }
    const theme = JSON.parse(readFileSync(themePath, "utf-8"));
    return c.json(theme);
  });

  app.all("/modules/:name/*", moduleProxyBodyLimit, async (c) => {
    const moduleName = c.req.param("name");
    const modulesPath = join(homePath, "system/modules.json");

    if (!existsSync(modulesPath)) {
      return c.text("No modules registered", 404);
    }

    const modules = JSON.parse(readFileSync(modulesPath, "utf-8")) as Array<{
      name: string;
      port: number;
      status: string;
    }>;

    const mod = modules.find((m) => m.name === moduleName);
    if (!mod) {
      return c.text(`Module "${moduleName}" not found`, 404);
    }

    const subPath = c.req.path.replace(`/modules/${moduleName}`, "") || "/";
    const targetUrl = `http://localhost:${mod.port}${subPath}`;

    const res = await fetch(targetUrl, {
      method: c.req.method,
      headers: c.req.raw.headers,
      signal: AbortSignal.timeout(30_000),
      body: c.req.method !== "GET" && c.req.method !== "HEAD"
        ? c.req.raw.body
        : undefined,
    });

    return new Response(res.body, {
      status: res.status,
      headers: res.headers,
    });
  });

  app.get("/api/tasks", (c) => {
    const status = c.req.query("status");
    const tasks = listTasks(dispatcher.db, status ? { status } : undefined);
    return c.json(tasks);
  });

  app.post("/api/tasks", taskBodyLimit, async (c) => {
    const body = await c.req.json<{ type?: string; input: string; priority?: number }>();
    if (!body.input || typeof body.input !== "string") {
      return c.json({ error: "input is required" }, 400);
    }
    const id = createTask(dispatcher.db, {
      type: body.type ?? "todo",
      input: body.input,
      priority: body.priority,
    });
    const task = getTask(dispatcher.db, id);
    broadcast({
      type: "task:created",
      task: { id, type: body.type ?? "todo", status: "pending", input: body.input },
    });
    return c.json({ id, task }, 201);
  });

  app.get("/api/tasks/:id", (c) => {
    const task = getTask(dispatcher.db, c.req.param("id"));
    if (!task) return c.json({ error: "Not found" }, 404);
    return c.json(task);
  });

  const appManagement = registerAppManagementRoutes(app, {
    homePath, appRegistry: options.appRegistry, runningVersion: options.runningVersion, storeFeatureGate: options.storeFeatureGate,
    ...(options.appRemoval ? { appRemoval: options.appRemoval } : {}),
  });

  const { cronRuns } = options;
  app.get("/api/cron", async (c) => {
    const jobs = cronService.listJobs();
    if (!cronRuns?.runs || jobs.length === 0) return c.json(jobs);
    try {
      const latest = await cronRuns.runs.latestByJob(cronRuns.ownerId, jobs.map((job) => job.id));
      return c.json(jobs.map((job) => {
        const run = latest.get(job.id);
        return run ? { ...job, lastRun: toCronRun(run) } : job;
      }));
    } catch (error: unknown) {
      // The schedules still list; only their latest run is missing.
      logBestEffortFailure("Cron latest runs unavailable", error);
      return c.json(jobs);
    }
  });

  registerCronRunRoutes(app, { cronService, access: cronRuns, bodyLimit: bodyLimit({ maxSize: 4096 }), logBestEffortFailure });

  /** Parsed JSON body, or undefined when the body is not JSON. */
  async function readCronBody(c: Context, route: string): Promise<unknown> {
    try {
      return await c.req.json<unknown>();
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) {
        console.warn(`[gateway] Could not read ${route} body:`, err instanceof Error ? err.name : "UnknownError");
      }
      return undefined;
    }
  }

  app.post("/api/cron", cronBodyLimit, async (c) => {
    const parsed = CreateCronJobBodySchema.safeParse(await readCronBody(c, "cron create"));
    if (!parsed.success) return c.json({ error: "Invalid cron job" }, 400);
    const { name, message, schedule, target, notify, runAs } = parsed.data;
    // A job without a channel to remind runs through the Matrix agent (spec 2796); runAs marks it so.
    const reminder = Boolean(target?.channel && target?.chatId);
    if (!reminder && !agentCronScheduleAllowed(schedule)) return c.json({ error: "Agent schedules run at most once a minute" }, 400);
    const job: CronJob = {
      id: crypto.randomUUID(),
      name,
      message,
      schedule,
      ...(target ? { target } : {}),
      notify: notify ?? true,
      ...(runAs || !reminder ? { runAs: runAs ?? { kind: "agent", label: "Matrix", project: null } } : {}),
      createdAt: new Date().toISOString(),
    };
    cronService.addJob(job);
    return c.json(job, 201);
  });

  app.patch("/api/cron/:id", cronBodyLimit, async (c) => {
    const id = CronJobIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Invalid cron job id" }, 400);
    const parsed = PatchCronJobBodySchema.safeParse(await readCronBody(c, "cron update"));
    if (!parsed.success) return c.json({ error: "Invalid cron job update" }, 400);
    const { paused, notify } = parsed.data;
    let job: CronJob | null = null;
    // Pause first: a refused resume leaves the notify switch as it was too.
    if (paused !== undefined) {
      const result = cronService.setPaused(id.data, paused);
      if (result.status === "not_found") return c.json({ error: "Not found" }, 404);
      if (result.status === "expired") return c.json({ error: "This one-time schedule has already passed" }, 409);
      job = result.job;
    }
    if (notify !== undefined) job = cronService.setNotify(id.data, notify);
    if (!job) return c.json({ error: "Not found" }, 404);
    return c.json(job);
  });

  app.delete("/api/cron/:id", cronBodyLimit, async (c) => {
    const id = c.req.param("id");
    const removed = cronService.removeJob(id);
    if (!removed) return c.json({ error: "Not found" }, 404);
    if (cronRuns?.runs && CronJobIdSchema.safeParse(id).success) {
      try {
        await cronRuns.runs.deleteForJob(cronRuns.ownerId, id);
      } catch (error: unknown) {
        // The job is gone; its bounded history is pruned with later writes.
        logBestEffortFailure("Cron run history delete failed", error);
      }
    }
    return c.json({ ok: true });
  });

  app.get("/api/channels/status", (c) => {
    return c.json(channelManager.status());
  });

  app.get("/api/identity", (c) => {
    return c.json(loadHandle(homePath));
  });

  app.get("/api/profile", (c) => {
    const profilePath = join(homePath, "system", "profile.md");
    if (!existsSync(profilePath)) return c.text("No profile", 404);
    return c.text(readFileSync(profilePath, "utf-8"));
  });

  app.get("/api/ai-profile", (c) => {
    const aiProfilePath = join(homePath, "system", "ai-profile.md");
    if (!existsSync(aiProfilePath)) return c.text("No AI profile", 404);
    return c.text(readFileSync(aiProfilePath, "utf-8"));
  });

  app.get("/api/logs", (c) => {
    const date = c.req.query("date") ?? new Date().toISOString().slice(0, 10);
    const source = c.req.query("source");
    const entries = interactionLogger.query({ date, source });
    return c.json({ entries, totalCost: interactionLogger.totalCost(date) });
  });

  app.get("/api/security/audit", async (c) => {
    const { runSecurityAudit } = await import("@matrix-os/kernel/security/audit");
    const report = await runSecurityAudit(homePath);
    return c.json(report);
  });

  return appManagement;
}
