import type { BeforeGmailSend } from "./gmail-send-admission.js";
import { executeFinanceWriteAction } from "./finance-writes.js";
import { isBoundedManagedAction, BoundedManagedActionError } from "./bounded-managed-action.js";
import type { ServiceAction, ServiceDefinition } from "./types.js";
import type { PipedreamConnectClient } from "./pipedream.js";
import { validateActionParams } from "./parameter-validation.js";
import { BoundedPipedreamReadError } from "./pipedream-bounded-get.js";
import { DriveContentError } from "./drive-content.js";
import { executeCatalogBoundAction } from "./catalog-bound-action.js";
import { withGmailDraftVersion, type GmailDraftLocks } from "./gmail-draft-version.js";

export class IntegrationActionNotImplementedError extends Error {
  readonly serviceId: string;
  readonly actionId: string;

  constructor(serviceId: string, actionId: string) {
    super(
      `Action ${serviceId}/${actionId} is not implemented on this gateway. ` +
      `It has no componentKey (Pipedream Actions API didn't match it) and no directApi block. ` +
      `Add one to packages/gateway/src/integrations/registry.ts.`,
    );
    this.name = "IntegrationActionNotImplementedError";
    this.serviceId = serviceId;
    this.actionId = actionId;
  }
}

export async function executeIntegrationAction(opts: {
  pipedream: PipedreamConnectClient;
  externalUserId: string;
  /** `user_id` names the owner of a recorded Gmail send; without it a stored draft is not sent. */
  connection: { pipedream_account_id: string; user_id?: string };
  def: ServiceDefinition;
  actionDef: ServiceAction;
  serviceId: string;
  actionId: string;
  params?: Record<string, unknown>;
  beforeSend?: BeforeGmailSend;
  signal?: AbortSignal;
  /** Required for Gmail draft mutations; without it they are refused. */
  draftLocks?: GmailDraftLocks;
}): Promise<{ data: unknown; summary?: string }> {
  const { pipedream, externalUserId, connection, def, actionDef, serviceId, actionId, params } = opts;
  const beforeSend = serviceId === "gmail" ? opts.beforeSend : undefined;
  const signal = serviceId === "gmail" ? opts.signal : undefined;
  const control: [BeforeGmailSend?, AbortSignal?] = signal ? [beforeSend, signal] : beforeSend ? [beforeSend] : [];
  const boundedControl: [AbortSignal?, BeforeGmailSend?] = beforeSend ? [signal, beforeSend] : signal ? [signal] : [];

  if (actionDef.paramsSchema && !validateActionParams(actionDef, params).valid) {
    throw new Error("Invalid action parameters");
  }
  if (isBoundedManagedAction(serviceId, actionId)) {
    if (!pipedream.boundedManagedAction) throw new BoundedManagedActionError();
    return { data: await pipedream.boundedManagedAction({ externalUserId,
      accountId: connection.pipedream_account_id, serviceId, actionId, params }) };
  }
  const financeWrite = await executeFinanceWriteAction({ pipedream, externalUserId,
    accountId: connection.pipedream_account_id, serviceId, actionId, params });
  if (financeWrite) return financeWrite;
  const boundCatalog = await executeCatalogBoundAction({ pipedream, externalUserId,
    accountId: connection.pipedream_account_id, serviceId, actionId, params });
  if (boundCatalog) return boundCatalog;
  if (serviceId === "google_drive" && actionId === "read_file") {
    if (!pipedream.readDriveFile) throw new DriveContentError();
    return { data: await pipedream.readDriveFile({ ...params, externalUserId, accountId: connection.pipedream_account_id }) };
  }
  if (serviceId === "gmail" && actionId === "delete_unused_label") {
    if (!pipedream.deleteUnusedGmailLabel) throw new Error("Integration action unavailable");
    return { data: await pipedream.deleteUnusedGmailLabel({ ...params, externalUserId,
      accountId: connection.pipedream_account_id }, ...boundedControl) };
  }
  if (serviceId === "gmail" && actionId === "get_message_text") {
    if (!pipedream.boundedGmailGet) throw new BoundedPipedreamReadError();
    return { data: await pipedream.boundedGmailGet({ externalUserId, accountId: connection.pipedream_account_id,
      kind: 'message-text', id: String(params?.messageId) }, ...boundedControl) };
  }
  if (serviceId === "gmail" && actionId === "get_attachment") {
    if (!pipedream.boundedGmailGet) throw new BoundedPipedreamReadError();
    return { data: await pipedream.boundedGmailGet({ externalUserId, accountId: connection.pipedream_account_id,
      kind: "attachment", id: String(params?.messageId), attachmentId: String(params?.attachmentId) }, ...boundedControl) };
  }
  // New thread discovery/ID actions always use a raw capped response, including
  // ordinary callers; a generic SDK parse is not a byte limit.
  if (serviceId === "gmail" && (actionId === "list_threads" || actionId === "get_thread_ids")) {
    if (!pipedream.boundedGmailGet) throw new BoundedPipedreamReadError();
    const identity = { externalUserId, accountId: connection.pipedream_account_id };
    return { data: await pipedream.boundedGmailGet(actionId === "list_threads"
      ? { ...identity, kind: "threads", ...(params?.pageToken !== undefined ? { pageToken: String(params.pageToken) } : {}) }
      : { ...identity, kind: "thread-ids", id: String(params?.threadId) }, ...boundedControl) };
  }

  // Discovered components have different parameter/cursor contracts.
  // Preserve reviewed direct mappings when both execution paths exist.
  if (actionDef.componentKey && !actionDef.directApi) {
    if (beforeSend) throw new IntegrationActionNotImplementedError(serviceId, actionId);
    const safeParams = Object.fromEntries(
      Object.entries(params ?? {}).filter(([k]) => k !== def.pipedreamApp),
    );
    const configuredProps: Record<string, unknown> = {
      ...safeParams,
      [def.pipedreamApp!]: { authProvisionId: connection.pipedream_account_id },
    };
    const result = await pipedream.runAction({
      externalUserId,
      componentKey: actionDef.componentKey,
      configuredProps,
    });
    const exports = result.exports as Record<string, unknown> | undefined;
    return {
      data: result.ret,
      summary: typeof exports?.$summary === "string" ? exports.$summary : undefined,
    };
  }

  if (actionDef.directApi) {
    const api = actionDef.directApi;
    const url = typeof api.url === "function" ? api.url(params ?? {}) : api.url;
    const accountId = connection.pipedream_account_id;
    const ifMatch = api.ifMatch?.(params ?? {});
    const headers = api.staticHeaders || ifMatch
      ? { ...api.staticHeaders, ...(ifMatch ? { "If-Match": ifMatch } : {}) }
      : undefined;

    const request = { externalUserId, accountId, url, ...(headers ? { headers } : {}) };
    const mapParams = () => ({ ...request, params: api.mapParams?.(params ?? {}) });
    const mapBody = () => ({ ...request, body: api.mapBody ? api.mapBody(params ?? {}) : (params ?? {}) });
    const dispatch = (sendControl = control) => {
      switch (api.method) {
        case "GET": return pipedream.proxyGet(mapParams(), ...sendControl);
        case "DELETE": return pipedream.proxyDelete(mapParams(), ...sendControl);
        case "POST": return pipedream.proxyPost(mapBody(), ...sendControl);
        case "PUT": return pipedream.proxyPut(mapBody(), ...sendControl);
        case "PATCH": return pipedream.proxyPatch(mapBody(), ...sendControl);
        default: {
          const _exhaustive: never = api.method;
          throw new Error(`Unsupported directApi method: ${String(_exhaustive)}`);
        }
      }
    };
    if (serviceId === "gmail" && (actionId === "update_draft" || actionId === "send_draft" || actionId === "delete_draft")) {
      return { data: await withGmailDraftVersion(pipedream, { externalUserId, accountId }, actionId, params ?? {}, control, dispatch, opts.draftLocks, connection.user_id) };
    }
    return { data: await dispatch() };
  }

  throw new IntegrationActionNotImplementedError(serviceId, actionId);
}
