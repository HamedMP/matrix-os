import { FIGMA_SERVICE_ID } from "@matrix-os/contracts/figma-integration";
import type { Context } from "hono";
import { z } from "zod/v4";
import { createMessageSafeCallParser } from "./slack-thread-action.js";
import { admitGoogleCollection, type GoogleCollectionAdmission } from "./collection-hook.js";
import { executeIntegrationAction } from "./action-execution.js";
import { integrationActionFailure, integrationActionSuccess } from "./call-outcome.js";
import { formatActionParamValidationError, validateActionParams } from "./parameter-validation.js";
import { AMBIGUOUS_CONNECTION_ERROR, resolveManagedIntegrationCall } from "./connection-selection.js";
import { getAction, getService, getServiceByPipedreamApp } from "./registry.js";
import { postHogRebindRequired, savedPostHogAction, savedPostHogParams, selectedPostHogRestAction, selectPostHogAgentRead } from "./posthog-saved-calls.js";
import type { IntegrationBroadcast, IntegrationRoutesOpts } from "./routes.js";
import type { PipedreamConnectClient } from "./pipedream.js";
import { selectIntegrationActionTransport, type IntegrationActionTransports } from "./action-transport.js";
import { isLegacyGmailConnection, isNativeGmailConnection, LEGACY_GMAIL_RECONNECT, type LegacyGmailRetirement } from "./legacy-gmail-retirement.js";
import { selectWorkspaceConnection, retiredWorkspaceServices, RECONNECT_SERVICES, WORKSPACE_RECONNECT } from "./google-workspace/legacy.js";
import { isWorkspaceAccountId } from "./google-workspace/types.js";

const parseCall = createMessageSafeCallParser({
  service: z.string().min(1),
  action: z.string().min(1),
  label: z.string().trim().min(1).max(100).optional(),
  connectionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});
export interface IntegrationCallHandlerDependencies extends Pick<IntegrationRoutesOpts, "db" | "mcpPresetBroker" | "googleWorkspace">, IntegrationActionTransports, LegacyGmailRetirement {
  googleCollection?: GoogleCollectionAdmission;
  requireUser(c: Context): Promise<string | null>;
  getOrCreateExternalId(uid: string): Promise<string>;
  consumePendingLabel(key: string): string | undefined;
  applyExplicitReconnectLabel(row: { id: string; inserted: boolean }, explicitLabel: string | undefined): Promise<void>;
  resolveAccountEmail(pipedream: PipedreamConnectClient, externalUserId: string, accountId: string, service: string): Promise<string | undefined>;
  emit: IntegrationBroadcast;
}
/** General call orchestration, extracted without changing preset/account-sync behavior. */
export function createIntegrationCallHandler(deps: IntegrationCallHandlerDependencies) {
  const { db, pipedream, requireUser, mcpPresetBroker, getOrCreateExternalId, consumePendingLabel, applyExplicitReconnectLabel, resolveAccountEmail, emit } = deps;
  return async (c: Context): Promise<Response> => {
    const uid = await requireUser(c);
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch (err: unknown) {
      console.warn("[integrations] Invalid call JSON:", err instanceof Error ? err.message : String(err));
      return c.json({ error: "Invalid JSON" }, 400);
    }

    const parsed = parseCall(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const { service: requestedService, action: requestedAction, label, params: requestedParams } = parsed.data;
    let { connectionId } = parsed.data;
    const savedPostHog = savedPostHogAction(requestedService, requestedAction);
    const service = savedPostHog?.service ?? requestedService;
    const action = savedPostHog?.action ?? requestedAction;
    let rest: Awaited<ReturnType<typeof selectedPostHogRestAction>>;
    try {
      const named = connectionId ? undefined : await selectPostHogAgentRead(parsed.data, uid, mcpPresetBroker);
      if (named?.kind === "ambiguous") return c.json({ error: AMBIGUOUS_CONNECTION_ERROR }, 409);
      if (named?.kind === "denied") return c.json({ error: "Action not permitted" }, 403);
      if (named?.kind === "found") connectionId = named.connectionId;
      rest = await selectedPostHogRestAction(service, action, requestedParams, uid, connectionId, mcpPresetBroker);
    } catch (error: unknown) {
      return integrationActionFailure(c, error, service, action);
    }
    const params = rest?.params ?? (savedPostHog ? savedPostHogParams(action, requestedParams) : requestedParams);
    if (rest && !connectionId) return c.json(postHogRebindRequired(action, false), 409);
    if (savedPostHog && !rest) {
      // A caller-supplied REST region cannot select or attest to the OAuth grant's region.
      const hasRegion = Object.hasOwn(params ?? {}, "region");
      if (!connectionId || hasRegion) return c.json(postHogRebindRequired(action, hasRegion), 409);
      if (action !== "list_projects" && params?.projectId === undefined) {
        return c.json({ error: "The saved action requires an explicit project ID." }, 400);
      }
    }

    const def = getService(service);
    if (!def) {
      return c.json({ error: `Unknown service: ${service}` }, 400);
    }

    const actionDef = getAction(service, rest?.id === "update_insight" ? "update_insight_metadata" : action);
    if (!actionDef) {
      return c.json({ error: `Unknown action: ${action} for service ${service}` }, 400);
    }

    // Validate action params against the registry definition
    if (rest && (params?.region !== rest.region || !rest.definition.schema.safeParse(params).success)) {
      return c.json({ error: "Invalid action parameters" }, 400);
    }
    const paramValidation = rest ? { valid: true as const } : validateActionParams(actionDef, params);
    if (!paramValidation.valid) {
      return c.json({
        error: formatActionParamValidationError(paramValidation),
        missing: paramValidation.missing.length > 0 ? paramValidation.missing : undefined,
        type_errors: paramValidation.typeErrors.length > 0 ? paramValidation.typeErrors : undefined,
        value_errors: paramValidation.valueErrors?.length ? paramValidation.valueErrors : undefined,
      }, 400);
    }

    if (def.connectorKind === "mcp_preset" || def.connectorKind === "managed_oauth") {
      if (!mcpPresetBroker) return c.json({ error: "Integration service unavailable" }, 503);
      try {
        const selected = await resolveManagedIntegrationCall({ service, label, connectionId,
          listConnections: async () => {
            const rows = await mcpPresetBroker.listConnections(uid);
            return rest ? rows.filter(row => row.id === connectionId) : rows;
          } });
        if (selected.kind === "ambiguous") return c.json({ error: AMBIGUOUS_CONNECTION_ERROR }, 409);
        if (selected.kind === "denied") {
          return c.json(savedPostHog ? postHogRebindRequired(action, false) : { error: "Action not permitted" }, 403);
        }
        const data = await mcpPresetBroker.call({
          userId: uid,
          service: def,
          actionId: rest?.id ?? action,
          params,
          ...(selected.kind === "found" ? { connectionId: selected.connectionId } : {}),
        });
        return c.json({ data, service: requestedService, action: requestedAction });
      } catch (err) {
        if (err && typeof err === "object" && "code" in err
          && err.code === "unsupported_granola_parameter"
          && "parameter" in err
          && ["folderId", "timeRange", "limit"].includes(String(err.parameter))) {
          const parameter = String(err.parameter);
          return c.json({
            error: `Parameter ${parameter} is not supported by this connection`,
            code: "unsupported_parameter",
            parameter,
          }, 400);
        }
        if (err && typeof err === "object" && "code" in err && (err.code === "org_policy_denied" || (rest && err.code === "forbidden"))) {
          return c.json({ error: "Action not permitted" }, 403);
        }
        if (service === FIGMA_SERVICE_ID) return integrationActionFailure(c, err, service, action);
        console.error("[integrations] MCP preset call failed:", err instanceof Error ? err.message : String(err));
        return c.json({ error: "Integration call failed" }, 502);
      }
    }

    if (!pipedream && service !== "gmail" && !deps.googleWorkspace?.supports(service)) {
      return c.json({ error: "Integration service unavailable" }, 503);
    }

    // Find the user's active connection for this service. On cache miss
    // (no row in local DB), pull the authoritative list from Pipedream and
    // upsert any new accounts -- this fixes the "just connected via chat, no
    // webhook available in local dev" flow where the OAuth completes at
    // Pipedream but the webhook never reaches the gateway. Without this
    // retry, the agent saw "not connected" forever and looped on new connect
    // links.
    const listConnections = () => label && !connectionId && RECONNECT_SERVICES.includes(service)
      ? db.listConnectedServices(uid, { includeExpiredFor: [service] }) : db.listConnectedServices(uid);
    const connections = await listConnections();
    const workspace = await selectWorkspaceConnection(deps.googleWorkspace, uid, service, connections, label, connectionId);
    if (workspace.reconnect) return c.json(WORKSPACE_RECONNECT, 409);
    let selection = workspace.selection;
    if (selection.kind === "ambiguous") return c.json({ error: AMBIGUOUS_CONNECTION_ERROR }, 409);
    let connection = selection.kind === "found" ? selection.connection : undefined;
    // A bot's saved grant names a specific row. Never sync/reselect a missing
    // row, because the same label may now belong to a different account.
    if (connectionId && connection?.id !== connectionId) return c.json({ error: "Action not permitted" }, 403);

    const retiredGmail = service === "gmail" && (!connection || isLegacyGmailConnection(connection)) && await deps.isLegacyGmailRetired?.(uid);
    if (!connection && pipedream && !retiredGmail && !workspace.retired) {
      try {
        const skipLegacyGmail = service === "gmail" ? retiredGmail : await deps.isLegacyGmailRetired?.(uid);
        const extId = await getOrCreateExternalId(uid);
        const pdAccounts = await pipedream.listAccounts(extId);
        const existingPdIds = new Set(connections.map((s) => s.pipedream_account_id));
        const retired = await retiredWorkspaceServices(deps.googleWorkspace, uid);
        const newAccounts = pdAccounts.flatMap(acc => {
          const matchedService = getServiceByPipedreamApp(acc.app);
          return !existingPdIds.has(acc.id) && matchedService && !(skipLegacyGmail && matchedService.id === "gmail")
            && !retired.includes(matchedService.id)
            ? [{ ...acc, serviceId: matchedService.id }] : [];
        });
        if (newAccounts.length > 0) {
          await Promise.all(
            newAccounts.map(async (acc) => {
              const pendingKey = `${extId}:${acc.app}`;
              const explicitLabel = consumePendingLabel(pendingKey);
              const lbl = explicitLabel ?? acc.serviceId;
              // Do not fetch Gmail profile data before canonical account admission.
              const resolvedEmail = acc.email
                ?? (acc.serviceId === "gmail" && deps.googleCollection ? undefined : await resolveAccountEmail(pipedream, extId, acc.id, acc.serviceId));
              const row = await db.connectService({
                userId: uid,
                service: acc.serviceId,
                pipedreamAccountId: acc.id,
                accountLabel: lbl,
                accountEmail: resolvedEmail,
                scopes: [],
              });
              await applyExplicitReconnectLabel(row, explicitLabel);
              if (row.inserted) {
                emit({ type: "integration:connected", service: row.service, accountLabel: lbl });
              }
            }),
          );
          // Re-read after the upserts and retry the lookup.
          const refreshed = await listConnections();
          const current = await selectWorkspaceConnection(deps.googleWorkspace, uid, service, refreshed, label);
          if (current.reconnect) return c.json(WORKSPACE_RECONNECT, 409);
          selection = current.selection;
          if (selection.kind === "ambiguous") return c.json({ error: AMBIGUOUS_CONNECTION_ERROR }, 409);
          connection = selection.kind === "found" ? selection.connection : undefined;
        }
      } catch (err) {
        // Sync-on-miss is best-effort. If Pipedream is down or the listAccounts
        // call fails, fall through to the normal "not connected" response
        // instead of 500'ing the request. The error is logged for debugging.
        console.warn(
          `[integrations] sync-on-miss failed for ${service}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    if (connection?.status === "expired") return c.json(WORKSPACE_RECONNECT, 409);
    if (!connection) {
      if (label) {
        const available = connections
          .filter((s) => s.service === service)
          .map((s) => s.account_label);
        return c.json({
          error: `No ${service} account with label "${label}"`,
          available_labels: available.length > 0 ? available : undefined,
          connect_hint: available.length === 0
            ? `Use POST /api/integrations/connect with { "service": "${service}" } to connect it first.`
            : undefined,
        }, available.length > 0 ? 400 : 404);
      }
      return c.json({
        error: `Service ${service} is not connected`,
        connect_hint: `Use POST /api/integrations/connect with { "service": "${service}" } to connect it first.`,
      }, 404);
    }

    if (retiredGmail && isLegacyGmailConnection(connection)) return c.json(LEGACY_GMAIL_RECONNECT, 409);
    if (isWorkspaceAccountId(connection.pipedream_account_id)) {
      if (!deps.googleWorkspace) return c.json({ error: "Integration service unavailable" }, 503);
      try {
        const { data, summary } = await deps.googleWorkspace.execute(uid, connection, { actionId: action, params, signal: c.req.raw.signal });
        return await integrationActionSuccess(c, { db, connectionId: connection.id, service, action, data, summary, risk: actionDef.risk });
      } catch (error: unknown) { return integrationActionFailure(c, error, service, action); }
    }
    const transport = selectIntegrationActionTransport(deps, connection);
    if (!transport) return c.json({ error: "Integration service unavailable" }, 503);
    const externalId = isNativeGmailConnection(connection)
      ? (await db.getUserById(uid))?.pipedream_external_id ?? uid
      : await getOrCreateExternalId(uid);
    let lease: Awaited<ReturnType<typeof admitGoogleCollection>>;

    try {
      lease = await admitGoogleCollection(deps.googleCollection, c, uid, connection, "/call");
      const { data, summary } = await executeIntegrationAction({
        pipedream: transport,
        externalUserId: externalId,
        connection,
        def,
        actionDef,
        serviceId: service,
        actionId: action,
        params,
        beforeSend: lease?.beforeSend,
        signal: c.req.raw.signal,
      });

      return await integrationActionSuccess(c, { db, connectionId: connection.id, service, action, data, summary, risk: actionDef.risk, beforeRelease: lease?.release });
    } catch (err: unknown) {
      try { await lease?.release(); } catch (releaseError) { return integrationActionFailure(c, releaseError, service, action); }
      return integrationActionFailure(c, err, service, action);
    }
  };
}
