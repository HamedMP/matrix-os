/** Register owner system, update, usage, push and client-error routes. */
import { bodyLimit } from "hono/body-limit";
import type { Context, Hono } from "hono";
import { z } from "zod/v4";
import { PinnedHostUpdateDispatchSchema } from "@matrix-os/contracts/pinned-host-update";
import { createUsageTracker } from "@matrix-os/kernel";
import { installPostHogHonoErrorTracking } from "@matrix-os/observability";
import { describePushStorageError, PushTokenStorageUnavailableError, type PushAdapter } from "../channels/push.js";
import {
  CLIENT_ERROR_LOG_BODY_LIMIT, ClientErrorReportSchema,
  forwardClientErrorToPostHog, writeClientErrorReport,
} from "../client-error-log.js";
import type { InteractionLogger } from "../logger.js";
import {
  hasVerifiedRuntimeBearer, isInteractiveOwnerPrincipal, isRequestPrincipalError, mapRequestPrincipalError,
  requireRequestPrincipal,
} from "../request-principal.js";
import { timingSafeStringEquals } from "../security/timing-safe.js";
import { getSystemInfo, readPackagedBuildCommit, readReleaseInfo } from "../system-info.js";
import {
  checkForSystemUpdate, listSystemReleases, readSystemUpdateFailure,
  resolveInternalUpgradeInstallTarget, resolveInternalUpgradeStartTarget,
  resolveSystemUpdateChannel, startSystemUpdate, startSystemUpdateRepair,
} from "../system-update.js";
import { enqueuePinnedHostUpdate, readManagedHostUpdateState, verifyPinnedHostRollback } from "../pinned-host-update.js";
import type { GatewayConfig } from "./types.js";

const PushRegisterBodySchema = z.object({
  token: z.string().trim().min(1).max(512),
  platform: z.string().trim().min(1).max(32),
  identity: z.string().trim().min(1).max(512).optional(),
  mode: z.enum(["enable", "refresh"]).optional(),
}).strict();
const PushStatusBodySchema = z.object({
  token: z.string().trim().min(1).max(512),
}).strict();
const PushUnregisterBodySchema = PushStatusBodySchema.extend({
  deliveryToken: z.string().trim().min(1).max(512).optional(),
  mode: z.literal("unregister").optional(),
});

function pushStorageFailure(c: Context, err: unknown): Response {
  if (err instanceof PushTokenStorageUnavailableError) {
    console.error("[push] Owner database unavailable; push registration refused");
    return c.json({ error: "Push registration unavailable" }, 503);
  }
  console.error("[push] Push token storage failed:", describePushStorageError(err));
  return c.json({ error: "Push registration failed" }, 500);
}

export interface SystemOperatorRouteOptions {
  app: Hono;
  homePath: string;
  model: GatewayConfig["model"];
  runningVersion: string;
  interactionLogger: InteractionLogger;
  pushAdapter: PushAdapter;
  posthogErrorTracker: ReturnType<typeof installPostHogHonoErrorTracking>;
  ownerTelemetryDistinctId: string;
  upgradeBodyLimit: ReturnType<typeof bodyLimit>;
  logBestEffortFailure(context: string, error: unknown): void;
}

export function registerSystemOperatorRoutes(options: SystemOperatorRouteOptions): void {
  const { app, homePath, model, runningVersion, interactionLogger, pushAdapter,
    posthogErrorTracker, ownerTelemetryDistinctId, upgradeBodyLimit,
    logBestEffortFailure } = options;
  const pushOwnerIds = [process.env.MATRIX_USER_ID, process.env.MATRIX_CLERK_USER_ID]
    .filter((id): id is string => Boolean(id));
  // Native host services do not export build variables. Capture matching release
  // provenance once at registration; later installs cannot relabel this process.
  const installedAtStartup = readReleaseInfo();
  const runningRelease = installedAtStartup?.version === runningVersion ? installedAtStartup : undefined;
  const runningBuild = Object.freeze({
    sha: process.env.MATRIX_BUILD_SHA ?? readPackagedBuildCommit() ?? runningRelease?.gitCommit ?? "unknown",
    ref: process.env.MATRIX_BUILD_REF ?? runningRelease?.gitRef ?? "unknown",
    date: process.env.MATRIX_BUILD_DATE ?? runningRelease?.buildTime ?? "unknown",
  });
  app.get("/api/system/info", async (c) => {
    const info = getSystemInfo(homePath, { model: model, runningVersion, runningBuild });
    const today = new Date().toISOString().slice(0, 10);
    const managedUpdate = await readManagedHostUpdateState().catch((error: unknown) => {
      logBestEffortFailure("Failed to read managed update state", error);
      return undefined;
    });
    return c.json({ ...info, managedUpdate, todayCost: interactionLogger.totalCost(today) });
  });

  app.get("/api/system/update", async (c) => {
    const info = getSystemInfo(homePath, { model: model, runningVersion, runningBuild });
    const channel = resolveSystemUpdateChannel(c.req.query("channel"), {
      envChannel: process.env.MATRIX_UPDATE_CHANNEL,
      installedChannel: info.release?.channel,
    });
    if (!channel) return c.json({ error: "Invalid update channel" }, 400);
    const result = await checkForSystemUpdate({
      installed: info.release ?? {
        version: info.version,
        gitCommit: info.build.sha,
        gitRef: info.build.ref,
        buildTime: info.build.date,
      },
      platformUrl: process.env.MATRIX_UPDATE_MANIFEST_BASE_URL ?? process.env.PLATFORM_INTERNAL_URL,
      channel,
    });
    const installError = await readSystemUpdateFailure();
    return c.json({ ...result, installError });
  });

  app.get("/api/system/releases", async (c) => {
    const info = getSystemInfo(homePath, { model: model, runningVersion, runningBuild });
    const channel = resolveSystemUpdateChannel(c.req.query("channel"), {
      envChannel: process.env.MATRIX_UPDATE_CHANNEL,
      installedChannel: info.release?.channel,
    });
    if (!channel) return c.json({ error: "Invalid update channel" }, 400);
    const result = await listSystemReleases({
      platformUrl: process.env.MATRIX_UPDATE_MANIFEST_BASE_URL ?? process.env.PLATFORM_INTERNAL_URL,
      channel,
    });
    return c.json(result);
  });

  app.post("/system/backup", bodyLimit({ maxSize: 1024 }), (c) => {
    const token = process.env.MATRIX_SYSTEM_BACKUP_TOKEN;
    if (!token) {
      return c.json({ error: "Backup trigger not configured" }, 503);
    }
    const authHeader = c.req.header("authorization");
    const presented = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!timingSafeStringEquals(presented, token)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    return c.json({ error: "Backup trigger not implemented" }, 501);
  });

  async function startUpdateFromRequest(c: Context) {
    let body: unknown = {};
    try {
      body = await c.req.json();
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) {
        console.warn("[system-update] Failed to parse update request:", err);
      }
    }
    const info = getSystemInfo(homePath, { model: model, runningVersion, runningBuild });
    const parsedTarget = resolveInternalUpgradeStartTarget(body, {
      envChannel: process.env.MATRIX_UPDATE_CHANNEL,
      installedChannel: info.release?.channel,
    });
    if (!parsedTarget.ok) return c.json({ error: "Invalid request" }, 400);

    let installTarget: Extract<typeof parsedTarget.target, { type: "version" }>;
    try {
      installTarget = await resolveInternalUpgradeInstallTarget({
        target: parsedTarget.target,
        platformUrl: process.env.MATRIX_UPDATE_MANIFEST_BASE_URL ?? process.env.PLATFORM_INTERNAL_URL,
      });
    } catch (err: unknown) {
      console.warn("[system-update] Failed to resolve requested update version:", err instanceof Error ? err.message : String(err));
      return c.json({ error: "Update is unavailable" }, 503);
    }

    const result = await startSystemUpdate({ target: installTarget });
    if (!result.ok) {
      return c.json({ error: "Update not configured" }, 503);
    }
    const targetProperty =
      parsedTarget.target.type === "channel"
        ? { channel: parsedTarget.target.value, version: installTarget.value }
        : { version: parsedTarget.target.value };
    void posthogErrorTracker.captureEvent("matrix_system_update_requested", {
      distinctId: ownerTelemetryDistinctId,
      properties: {
        ...targetProperty,
        targetType: parsedTarget.target.type,
        handle: process.env.MATRIX_HANDLE,
      },
    }).catch((err: unknown) => {
      const kind = err instanceof Error ? err.name : typeof err;
      console.warn(`[posthog] Failed to queue system update event: ${kind}`);
    });
    return c.json({ ok: true, status: result.status, ...targetProperty }, 202);
  }

  app.post("/api/system/update", upgradeBodyLimit, startUpdateFromRequest);

  app.post("/api/system/update/pinned", upgradeBodyLimit, async (c) => {
    if (!hasVerifiedRuntimeBearer(c)) return c.json({ error: "Unauthorized" }, 401);
    const body = await c.req.json().catch((error: unknown) => {
      if (!(error instanceof SyntaxError)) logBestEffortFailure("Failed to parse pinned update", error);
      return null;
    });
    const request = PinnedHostUpdateDispatchSchema.safeParse(body);
    if (!request.success) return c.json({ error: "Invalid request" }, 400);
    const pin = request.data;
    if (pin.allowRollback !== (pin.rollbackProof !== undefined)
      || pin.allowRollback !== (pin.rollbackAttemptId !== undefined)) return c.json({ error: "Forbidden" }, 403);
    try {
      if (pin.allowRollback) {
        const operatorTransport = !c.req.header("x-platform-user-id")
          && timingSafeStringEquals(c.req.header("authorization"), `Bearer ${process.env.UPGRADE_TOKEN}`);
        if (!operatorTransport || !await verifyPinnedHostRollback(pin)) {
          return c.json({ error: "Forbidden" }, 403);
        }
      }
      const queued = await enqueuePinnedHostUpdate(request.data);
      if (queued === "busy") return c.json({ error: "Update in progress" }, 409);
      if (queued === "accepted") return c.json({ ok: true, status: "started" }, 202);
    } catch (error: unknown) {
      logBestEffortFailure("Failed to queue pinned update", error);
    }
    return c.json({ error: "Update is unavailable" }, 503);
  });

  app.post("/api/system/update/repair", upgradeBodyLimit, async (c) => {
    const result = await startSystemUpdateRepair();
    if (!result.ok) {
      return c.json({ error: "Update repair not configured" }, 503);
    }
    void posthogErrorTracker.captureEvent("matrix_system_update_repair_requested", {
      distinctId: ownerTelemetryDistinctId,
      properties: {
        handle: process.env.MATRIX_HANDLE,
      },
    }).catch((err: unknown) => {
      const kind = err instanceof Error ? err.name : typeof err;
      console.warn(`[posthog] Failed to queue system update repair event: ${kind}`);
    });
    return c.json({ ok: true, status: result.status }, 202);
  });

  app.post("/api/system/upgrade", upgradeBodyLimit, async (c) => {
    return startUpdateFromRequest(c);
  });

  const usageTracker = createUsageTracker(homePath);

  app.get("/api/usage", (c) => {
    try {
      const period = (c.req.query("period") ?? "daily") as string;
      const date = c.req.query("date") as string | undefined;
      const month = c.req.query("month") as string | undefined;

      if (period === "monthly") {
        return c.json(usageTracker.getMonthly(month));
      }
      return c.json(usageTracker.getDaily(date));
    } catch (err: unknown) {
      logBestEffortFailure("Failed to read usage stats", err);
      return c.json({ total: 0, byAction: {} });
    }
  });

  // Read-only POST keeps the device token out of URLs and access logs.
  app.post("/api/push/status", bodyLimit({ maxSize: 4096 }), async (c) => {
    let principal;
    try {
      principal = requireRequestPrincipal(c);
    } catch (err: unknown) {
      if (isRequestPrincipalError(err)) {
        const mapped = mapRequestPrincipalError(err, "Push registration unavailable");
        if (mapped.log) console.error("[push] Request principal misconfigured:", err.name);
        return c.json(mapped.body, mapped.status);
      }
      throw err;
    }
    if (pushOwnerIds.length ? !pushOwnerIds.includes(principal.userId) : principal.source !== "dev-default") {
      return c.json({ error: "Push registration unavailable" }, pushOwnerIds.length ? 403 : 503);
    }
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) logBestEffortFailure("Failed to parse push status", err);
      return c.json({ error: "Invalid push registration" }, 400);
    }
    const parsed = PushStatusBodySchema.safeParse(rawBody);
    if (!parsed.success) return c.json({ error: "Invalid push registration" }, 400);
    try {
      return c.json(await pushAdapter.getRegistrationStatus(parsed.data.token, principal.userId));
    } catch (err: unknown) {
      return pushStorageFailure(c, err);
    }
  });

  app.post("/api/push/register", bodyLimit({ maxSize: 4096 }), async (c) => {
    let principal;
    try {
      principal = requireRequestPrincipal(c);
    } catch (err: unknown) {
      if (isRequestPrincipalError(err)) {
        const mapped = mapRequestPrincipalError(err, "Push registration failed");
        if (mapped.log) console.error("[push] Request principal misconfigured:", err.name);
        return c.json(mapped.body, mapped.status);
      }
      throw err;
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) {
        logBestEffortFailure("Failed to parse push registration", err);
      }
      return c.json({ error: "Invalid push registration" }, 400);
    }

    const parsed = PushRegisterBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid push registration" }, 400);
    }

    try {
      if (parsed.data.mode === "refresh") {
        if (pushOwnerIds.length ? !pushOwnerIds.includes(principal.userId) : principal.source !== "dev-default") {
          return c.json({ error: "Push registration unavailable" }, pushOwnerIds.length ? 403 : 503);
        }
        const registered = await pushAdapter.refreshToken(parsed.data.token, parsed.data.platform, principal.userId, parsed.data.identity);
        return c.json({ ok: true, registered });
      }
      if (parsed.data.mode === "enable") {
        await pushAdapter.registerToken(parsed.data.token, parsed.data.platform, principal.userId, parsed.data.identity);
      } else {
        const registered = await pushAdapter.registerLegacyToken(parsed.data.token, parsed.data.platform, principal.userId, parsed.data.identity);
        if (!registered) return c.json({ error: "Push registration unavailable" }, 409);
      }
    } catch (err: unknown) {
      return pushStorageFailure(c, err);
    }
    return c.json({ ok: true });
  });

  app.delete("/api/push/register", bodyLimit({ maxSize: 4096 }), async (c) => {
    let principal;
    try {
      principal = requireRequestPrincipal(c);
    } catch (err: unknown) {
      if (isRequestPrincipalError(err)) {
        const mapped = mapRequestPrincipalError(err, "Push registration failed");
        if (mapped.log) console.error("[push] Request principal misconfigured:", err.name);
        return c.json(mapped.body, mapped.status);
      }
      throw err;
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) {
        logBestEffortFailure("Failed to parse push registration removal", err);
      }
      return c.json({ error: "Invalid push registration" }, 400);
    }

    const parsed = PushUnregisterBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid push registration" }, 400);
    }

    try {
      const { token, deliveryToken, mode } = parsed.data;
      if (mode === "unregister") {
        if (!hasVerifiedRuntimeBearer(c) && !isInteractiveOwnerPrincipal(c, principal)) return c.json({ error: "Unauthorized" }, 401);
        if (!pushOwnerIds.includes(principal.userId)) return c.json({ error: "Push registration unavailable" }, pushOwnerIds.length ? 403 : 503);
        await pushAdapter.unregisterToken(token, principal.userId, deliveryToken);
      } else if (deliveryToken) await pushAdapter.removeToken(token, principal.userId, deliveryToken);
      else await pushAdapter.removeToken(token, principal.userId);
    } catch (err: unknown) {
      return pushStorageFailure(c, err);
    }
    return c.json({ ok: true });
  });

  app.post("/api/client-errors", bodyLimit({ maxSize: CLIENT_ERROR_LOG_BODY_LIMIT }), async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) {
        console.warn("[client-error-log] Failed to parse client error report:", err);
      }
      return c.json({ error: "Invalid client error report" }, 400);
    }

    const parsed = ClientErrorReportSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid client error report" }, 400);
    }

    try {
      await writeClientErrorReport(homePath, parsed.data);
      // Fire-and-forget PostHog forwarding so client exceptions are visible
      // beyond the owner-local JSONL. Must never affect the 2xx response.
      forwardClientErrorToPostHog(posthogErrorTracker, ownerTelemetryDistinctId, parsed.data);
      return c.json({ ok: true });
    } catch (err: unknown) {
      console.warn("[client-error-log] Failed to persist client error report:", err instanceof Error ? err.message : String(err));
      return c.json({ error: "Unable to record client error" }, 500);
    }
  });

}
