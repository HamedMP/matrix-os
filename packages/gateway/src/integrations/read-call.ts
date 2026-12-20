import { isOutlookService } from "./outlook/oauth.js";
import { outlookAccess, type OutlookPolicy } from "./outlook/policy.js";
import { OutlookError } from "./outlook/http.js";
import type { OutlookGraph } from "./outlook/graph.js";
import { selectedOutlookCall } from "./outlook/selected-call.js";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import type { PlatformDb } from "../platform-db.js";
import { admitGoogleCollection, type GoogleCollectionAdmission } from "./collection-hook.js";
import { executeIntegrationAction } from "./action-execution.js";
import { integrationActionFailure, integrationActionSuccess } from "./call-outcome.js";
import { AMBIGUOUS_CONNECTION_ERROR, resolveIntegrationConnection } from "./connection-selection.js";
import { validateActionParams } from "./parameter-validation.js";
import type { PipedreamConnectClient } from "./pipedream.js";
import { getAction, getService } from "./registry.js";
import { postHogRebindRequired, savedPostHogAction, savedPostHogParams, selectedPostHogRestAction, selectPostHogAgentRead, type PostHogRestAccountLookup } from "./posthog-saved-calls.js";
import { executeJevBoundRead, validateJevBoundRead, JevBoundReadError, JevReadBindingSchema } from "./jev-bound-read.js";
import type { ServiceDefinition } from "./types.js";

/** Independent from Jev recipe binding; contains identity metadata only, never credentials. */
export const IntegrationAccountBindingSchema = z.strictObject({
  service: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  connectionId: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
  accountLabel: z.string().min(1).max(100).refine(value => !/[\u0000-\u001f\u007f]/.test(value)),
  expectedEmail: z.string().max(320).refine(value => !/[\u0000-\u001f\u007f]/.test(value)).nullable(),
});

const ReadCallBodySchema = z.strictObject({
  service: z.string().min(1).max(100),
  action: z.string().min(1).max(100),
  label: z.string().trim().min(1).max(100),
  params: z.record(z.string(), z.unknown()).optional(),
  binding: JevReadBindingSchema.optional(),
  accountBinding: IntegrationAccountBindingSchema.optional(),
  galleryImport: z.literal(true).optional(),
  connectionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/).optional(),
}).refine(body =>
  !(body.binding && body.accountBinding) && (!body.galleryImport || Boolean(body.accountBinding)));

/** The dedicated scoped route never syncs, chooses an account, or calls a preset without exact selection. */
export function createIntegrationReadCallRoutes(options: {
  db: PlatformDb;
  googleCollection?: GoogleCollectionAdmission;
  pipedream?: PipedreamConnectClient;
  outlookGraph?: OutlookGraph;
  outlookPolicy?: OutlookPolicy;
  resolveUserId: (c: Context) => Promise<string | null>;
  presetBroker?: PostHogRestAccountLookup & {
    listConnections(userId: string): Promise<Array<{
      id: string; service: string; account_label: string; account_email?: string | null; status: string;
    }>>;
    call(input: { userId: string; service: ServiceDefinition; actionId: string; params?: Record<string, unknown>; connectionId?: string }): Promise<unknown>;
  };
}): Hono {
  const app = new Hono();
  app.post("/read-call", bodyLimit({ maxSize: 65536 }), async (c) => {
    const uid = await options.resolveUserId(c);
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "BodyLimitError") {
        return c.json({ error: "Request too large" }, 413);
      }
      if (!(err instanceof SyntaxError)) console.warn("[integrations] Invalid read-call body:", err);
      return c.json({ error: "Invalid JSON" }, 400);
    }
    const parsed = ReadCallBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "Invalid request body" }, 400);
    const { service: requestedService, action: requestedAction, label, params: requestedParams, binding, accountBinding, connectionId } = parsed.data;
    if (binding && (requestedService !== "gmail" || label !== binding.accountLabel)) {
      return c.json({ error: "Action not permitted" }, 403);
    }
    if (accountBinding && (requestedService !== accountBinding.service || label !== accountBinding.accountLabel
      || (connectionId && connectionId !== accountBinding.connectionId))) {
      return c.json({ error: "Action not permitted" }, 403);
    }
    const savedPostHog = savedPostHogAction(requestedService, requestedAction);
    const service = savedPostHog?.service ?? requestedService;
    const action = savedPostHog?.action ?? requestedAction;
    let exactConnectionId = accountBinding?.connectionId ?? connectionId;
    let rest: Awaited<ReturnType<typeof selectedPostHogRestAction>>;
    try {
      const named = exactConnectionId ? undefined : await selectPostHogAgentRead(parsed.data, uid, options.presetBroker);
      if (named?.kind === "ambiguous") return c.json({ error: AMBIGUOUS_CONNECTION_ERROR }, 409);
      if (named?.kind === "denied") return c.json({ error: "Integration account unavailable" }, 400);
      if (named?.kind === "found") exactConnectionId = named.connectionId;
      rest = await selectedPostHogRestAction(service, action, requestedParams, uid, exactConnectionId, options.presetBroker);
    } catch (error: unknown) {
      return integrationActionFailure(c, error, service, action);
    }
    const params = rest?.params ?? (savedPostHog ? savedPostHogParams(action, requestedParams) : requestedParams);
    const def = getService(service);
    const actionDef = getAction(service, rest?.id === "update_insight" ? "update_insight_metadata" : action);
    if (!def || !actionDef) return c.json({ error: "Unknown integration action" }, 400);
    if ((rest?.definition.risk ?? actionDef.risk) !== "read") {
      return c.json({ error: "Action not permitted" }, 403);
    }
    if (rest && !exactConnectionId) return c.json(postHogRebindRequired(action, false), 409);
    if (savedPostHog && !rest) {
      const hasRegion = Object.hasOwn(params ?? {}, "region");
      if (!exactConnectionId || hasRegion) return c.json(postHogRebindRequired(action, hasRegion), 409);
      if (action !== "list_projects" && params?.projectId === undefined) {
        return c.json({ error: "The saved action requires an explicit project ID." }, 400);
      }
    }
    if (rest ? params?.region !== rest.region || !rest.definition.schema.safeParse(params).success : !validateActionParams(actionDef, params).valid) {
      return c.json({ error: "Invalid action parameters" }, 400);
    }

    if (def.connectorKind === "mcp_preset" || def.connectorKind === "managed_oauth") {
      if (!options.presetBroker || binding) return c.json({ error: "Integration unavailable" }, 503);
      try {
        const selected = resolveIntegrationConnection(
          (await options.presetBroker.listConnections(uid)).filter(connection =>
            connection.status === "active" && (!rest || connection.id === exactConnectionId)), service, label,
        );
        if (selected.kind === "ambiguous") return c.json({ error: "Integration account label is ambiguous" }, 409);
        if ((savedPostHog || rest) && (selected.kind === "missing" || selected.connection.id !== exactConnectionId)) {
          return c.json(postHogRebindRequired(action, false), 403);
        }
        if (selected.kind === "missing") return c.json({ error: "Integration account unavailable" }, 400);
        if (accountBinding) {
          const { id, account_email: email } = selected.connection;
          if (email === undefined) return c.json({ error: "Integration unavailable" }, 503);
          if (id !== accountBinding.connectionId || email !== accountBinding.expectedEmail) {
            return c.json({ error: "Integration account changed. Select the account again." }, 403);
          }
        }
        if (exactConnectionId && selected.connection.id !== exactConnectionId) return c.json({ error: "Action not permitted" }, 403);
        const data = await options.presetBroker.call({ userId: uid, service: def, actionId: rest?.id ?? action, params, connectionId: selected.connection.id });
        return c.json({ data, service, action });
      } catch (err: unknown) {
        if (rest && err && typeof err === "object" && "code" in err && (err.code === "forbidden" || err.code === "org_policy_denied")) {
          return c.json({ error: "Action not permitted" }, 403);
        }
        return integrationActionFailure(c, err, service, action);
      }
    }

    const pipedream = options.pipedream;
    if (!pipedream && !(options.outlookGraph && isOutlookService(service))) return c.json({ error: "Integration unavailable" }, 503);
    const selected = resolveIntegrationConnection(await options.db.listConnectedServices(uid), service, label, exactConnectionId);
    if (selected.kind === "ambiguous") return c.json({ error: "Integration account label is ambiguous" }, 409);
    if (selected.kind === "missing") return c.json({ error: "Integration account unavailable" }, 400);
    if (accountBinding && (
      selected.connection.user_id !== uid || selected.connection.status !== "active" ||
      selected.connection.id !== accountBinding.connectionId ||
      selected.connection.account_email !== accountBinding.expectedEmail
    )) return c.json({ error: "Integration account changed. Select the account again." }, 403);
    if (connectionId && selected.connection.id !== connectionId) return c.json({ error: "Action not permitted" }, 403);
    let lease: Awaited<ReturnType<typeof admitGoogleCollection>>;
    try {
      const access = await outlookAccess(options.outlookPolicy, uid, service);
      const native = selectedOutlookCall({ outlook: access.enabled ? options.outlookGraph : undefined, userId: uid,
        connection: selected.connection, action, params, signal: c.req.raw.signal });
      if (native) {
        const { data } = await native;
        return integrationActionSuccess(c, { db: options.db, connectionId: selected.connection.id, service, action, data, risk: actionDef.risk });
      }
      if (access.legacyRetired) throw new OutlookError("consent_required");
      if (!pipedream) return c.json({ error: "Integration unavailable" }, 503);
      const user = await options.db.getUserById(uid);
      if (!user?.pipedream_external_id) return c.json({ error: "Integration unavailable" }, 503);
      // This request gate does not qualify Jev onward processing.
      if (binding) validateJevBoundRead({ ownerId: uid, externalUserId: user.pipedream_external_id,
        connection: selected.connection, binding, action, params, pipedream, signal: c.req.raw.signal });
      lease = await admitGoogleCollection(options.googleCollection, c, uid, selected.connection, "/read-call");
      if (binding) {
        const data = await executeJevBoundRead({ ownerId: uid, externalUserId: user.pipedream_external_id,
          connection: selected.connection, binding, action, params, pipedream, signal: c.req.raw.signal, beforeSend: lease?.beforeSend });
        return await integrationActionSuccess(c, { db: options.db, connectionId: selected.connection.id, service, action, data, risk: actionDef.risk, beforeRelease: lease?.release });
      }
      const { data, summary } = await executeIntegrationAction({
        pipedream,
        externalUserId: user.pipedream_external_id,
        connection: selected.connection,
        def,
        actionDef,
        serviceId: service,
        actionId: action,
        params,
        beforeSend: lease?.beforeSend,
        signal: c.req.raw.signal,
      });
      return await integrationActionSuccess(c, {
        db: options.db,
        connectionId: selected.connection.id,
        service,
        action,
        data,
        summary,
        risk: actionDef.risk,
        beforeRelease: lease?.release,
      });
    } catch (err: unknown) {
      try { await lease?.release(); } catch (releaseError) { return integrationActionFailure(c, releaseError, service, action); }
      if (err instanceof JevBoundReadError) return c.json({ error: "Integration read unavailable" }, err.code === "denied" ? 403 : 503);
      return integrationActionFailure(c, err, service, action);
    }
  });
  return app;
}
