import { parseIntegrationAttemptStatus, parseIntegrationConnectionMethod, type IntegrationAttemptStatus } from "@matrix-os/contracts";
import { FIGMA_DISCONNECT_REQUIRED, FIGMA_SERVICE_ID, FigmaConnectionError } from "@matrix-os/contracts/figma-integration";
import { isMatrixOutlookConsentUrl } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { HOSTED_GATEWAY_URL } from "@/lib/hosted-origin";
import { assertNativeCallbackTarget, MOBILE_INTEGRATIONS_REDIRECT_URI } from "@/lib/native-callback-target";
export { MOBILE_INTEGRATIONS_REDIRECT_URI } from "@/lib/native-callback-target";
import { directIntegrationSyncService, GmailConnectionMethodSchema, GmailConnectionOptionsSchema, POSTHOG_OAUTH_SERVICE_ID, postHogRestChoiceState, type GmailConnectionMethod, type GmailConnectionOptions } from "@matrix-os/contracts/integration-marketplace";

import { buildGatewayRequestUrl, fetchAuthenticatedJson, fetchAuthenticatedResponse, type RequestToken } from "@/lib/requests/http";

const INTEGRATIONS_UNAVAILABLE_ERROR = "Integrations unavailable. Try again.";
const INTEGRATION_REFRESH_ERROR = "Could not refresh connection. Try again.";
const INTEGRATION_DELETE_ERROR = "Could not delete connection. Try again.";
const INTEGRATION_CONNECT_ERROR = "Could not start connection. Try again.";
const INTEGRATION_SYNC_ERROR = "Could not sync connections. Try again.";
const MAX_INTEGRATIONS = 100;
const SERVICE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CONNECTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const IntegrationServiceSchema = z.object({
  id: z.string().regex(SERVICE_ID),
  name: z.string().min(1).max(100),
  category: z.string().min(1).max(64),
  icon: z.string().min(1).max(64),
  description: z.string().max(180).optional(),
  authType: z.enum(["oauth", "keys"]).optional(),
  logoUrl: z.string().max(2_048).optional(),
});

const AvailableIntegrationsSchema = z.union([
  z.array(IntegrationServiceSchema).max(MAX_INTEGRATIONS),
  z.object({ services: z.array(IntegrationServiceSchema).max(MAX_INTEGRATIONS) })
    .transform((value) => value.services),
]);

const ConnectedIntegrationWireSchema = z.object({
  id: z.string().min(1).max(128),
  service: z.string().regex(SERVICE_ID),
  account_label: z.string().min(1).max(100),
  account_email: z.string().max(320).nullable(),
  status: z.string().min(1).max(32),
  connected_at: z.string().min(1).max(64),
  last_used_at: z.string().max(64).nullable().optional(),
  outlook_connection: z.enum(["matrix", "legacy"]).optional(),
  connection_method: z.unknown().optional(),
}).transform((value) => {
  const connectionMethod = parseIntegrationConnectionMethod(value.service, value.connection_method);
  return {
    id: value.id,
    service: value.service,
    accountLabel: value.account_label,
    accountEmail: value.account_email,
    status: value.status,
    connectedAt: value.connected_at,
    lastUsedAt: value.last_used_at ?? null,
    ...(value.outlook_connection ? { outlookConnection: value.outlook_connection } : {}),
    ...(connectionMethod ? { connectionMethod } : {}),
  };
});

const ConnectedIntegrationsSchema = z.union([
  z.array(ConnectedIntegrationWireSchema).max(MAX_INTEGRATIONS),
  z.object({ connections: z.array(ConnectedIntegrationWireSchema).max(MAX_INTEGRATIONS) })
    .transform((value) => value.connections),
]);

const RefreshConnectionResponseSchema = z.object({
  id: z.string().regex(CONNECTION_ID),
  service: z.string().regex(SERVICE_ID),
  status: z.literal("active"),
});

const DeleteConnectionResponseSchema = z.object({ ok: z.literal(true) });
const ConnectIntegrationResponseSchema = z.object({
  url: z.string().max(4096).url(),
  service: z.string().regex(SERVICE_ID),
  attemptId: z.uuid().optional(),
});

function isTrustedConnectUrl(value: string, serviceId: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return false;
    if (serviceId === POSTHOG_OAUTH_SERVICE_ID) {
      return (url.origin === "https://oauth.posthog.com" && url.pathname === "/oauth/authorize/")
        || (url.origin === HOSTED_GATEWAY_URL && postHogRestChoiceState(url) !== null);
    }
    if (serviceId === "figma") return url.origin === "https://www.figma.com" && url.pathname === "/oauth";
    if (url.hostname === "pipedream.com" || url.hostname.endsWith(".pipedream.com")) return true;
    return url.origin === HOSTED_GATEWAY_URL && url.pathname === "/auth/gmail"
      && [...url.searchParams.keys()].length === 1
      && /^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get("state") ?? "");
  } catch {
    return false;
  }
}
const SyncIntegrationsResponseSchema = z.object({
  synced: z.number().int().min(0).max(MAX_INTEGRATIONS),
  services: z.array(ConnectedIntegrationWireSchema).max(MAX_INTEGRATIONS),
});

export type IntegrationService = z.infer<typeof IntegrationServiceSchema>;
export type ConnectedIntegration = z.output<typeof ConnectedIntegrationWireSchema>;

export function fetchAvailableIntegrations(
  clerkToken: RequestToken,
  computerGatewayUrl: string,
): Promise<IntegrationService[]> {
  return fetchAuthenticatedJson({
    url: integrationUrl(computerGatewayUrl, "/api/integrations/available"),
    token: clerkToken,
    schema: AvailableIntegrationsSchema,
    errorMessage: INTEGRATIONS_UNAVAILABLE_ERROR,
  });
}

export function fetchConnectedIntegrations(
  clerkToken: RequestToken,
  computerGatewayUrl: string,
): Promise<ConnectedIntegration[]> {
  return fetchAuthenticatedJson({
    url: integrationUrl(computerGatewayUrl, "/api/integrations"),
    token: clerkToken,
    schema: ConnectedIntegrationsSchema,
    errorMessage: INTEGRATIONS_UNAVAILABLE_ERROR,
  });
}

export async function refreshIntegrationConnection(
  clerkToken: RequestToken,
  computerGatewayUrl: string,
  connectionId: string,
): Promise<void> {
  if (!CONNECTION_ID.test(connectionId)) throw new Error(INTEGRATION_REFRESH_ERROR);
  await fetchAuthenticatedJson({
    url: integrationUrl(
      computerGatewayUrl,
      `/api/integrations/${encodeURIComponent(connectionId)}/refresh`,
    ),
    token: clerkToken,
    schema: RefreshConnectionResponseSchema,
    errorMessage: INTEGRATION_REFRESH_ERROR,
    method: "POST",
  });
}

export async function deleteIntegrationConnection(
  clerkToken: RequestToken,
  computerGatewayUrl: string,
  connectionId: string,
): Promise<void> {
  if (!CONNECTION_ID.test(connectionId)) throw new Error(INTEGRATION_DELETE_ERROR);
  await fetchAuthenticatedJson({
    url: integrationUrl(
      computerGatewayUrl,
      `/api/integrations/${encodeURIComponent(connectionId)}`,
    ),
    token: clerkToken,
    schema: DeleteConnectionResponseSchema,
    errorMessage: INTEGRATION_DELETE_ERROR,
    method: "DELETE",
  });
}

export async function fetchGmailConnectionOptions(clerkToken: RequestToken, computerGatewayUrl: string): Promise<GmailConnectionOptions> {
  return fetchAuthenticatedResponse({
    url: integrationUrl(computerGatewayUrl, "/api/integrations/gmail/connection-options"),
    token: clerkToken,
    errorMessage: "Could not load Gmail connection options. Try again.",
    expectedStatuses: [404],
  }, async response => response.status === 404
    ? { methods: ["pipedream"], defaultMethod: "pipedream" }
    : GmailConnectionOptionsSchema.parse(await response.json()));
}

export interface IntegrationConnectOptions { connectionId?: string; connectionMethod?: GmailConnectionMethod; label?: string; onAttempt?: (attemptId: string) => void }

export async function createIntegrationConnectUrl(
  clerkToken: RequestToken,
  computerGatewayUrl: string,
  serviceId: string,
  options: IntegrationConnectOptions = {},
): Promise<string> {
  assertNativeCallbackTarget();
  const { connectionId } = options;
  if (!SERVICE_ID.test(serviceId) || (connectionId && !CONNECTION_ID.test(connectionId))) throw new Error(INTEGRATION_CONNECT_ERROR);
  if (options.connectionMethod && (serviceId !== "gmail" || !GmailConnectionMethodSchema.safeParse(options.connectionMethod).success)) throw new Error(INTEGRATION_CONNECT_ERROR);
  const label = options.label?.trim();
  if (label && label.length > 100) throw new Error(INTEGRATION_CONNECT_ERROR);
  const response = await fetchAuthenticatedResponse({
    url: integrationUrl(computerGatewayUrl, "/api/integrations/connect"),
    token: clerkToken,
    expectedStatuses: serviceId === FIGMA_SERVICE_ID ? [409] : undefined,
    errorMessage: INTEGRATION_CONNECT_ERROR,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      service: serviceId,
      redirectUri: MOBILE_INTEGRATIONS_REDIRECT_URI,
      ...(options.connectionMethod ? { connectionMethod: options.connectionMethod } : {}),
      ...(label ? { label } : {}),
      ...(connectionId ? { connectionId } : {}),
    }),
  }, async (result) => {
    const data: unknown = await result.json();
    if (result.status === 409 && z.object({ code: z.literal(FIGMA_DISCONNECT_REQUIRED) }).safeParse(data).success) {
      return FIGMA_DISCONNECT_REQUIRED;
    }
    if (!result.ok) throw new Error(INTEGRATION_CONNECT_ERROR);
    return ConnectIntegrationResponseSchema.refine(response =>
      response.service === serviceId && (isMatrixOutlookConsentUrl(serviceId, response.url, HOSTED_GATEWAY_URL)
        || (!connectionId && isTrustedConnectUrl(response.url, serviceId)))).parse(data);
  });
  if (response === FIGMA_DISCONNECT_REQUIRED) throw new FigmaConnectionError(FIGMA_DISCONNECT_REQUIRED);
  if (response.attemptId) options.onAttempt?.(response.attemptId);
  return response.url;
}

export async function fetchIntegrationConnectionAttempt(clerkToken: string, computerGatewayUrl: string, attemptId: string): Promise<IntegrationAttemptStatus> {
  if (!CONNECTION_ID.test(attemptId)) throw new Error(INTEGRATION_CONNECT_ERROR);
  return fetchAuthenticatedJson({
    url: integrationUrl(computerGatewayUrl, `/api/integrations/gmail/pipedream/attempts/${attemptId}`), token: clerkToken,
    errorMessage: "Could not confirm connection. Try connecting again.",
    schema: z.unknown().transform(value => { const receipt = parseIntegrationAttemptStatus(value); if (!receipt) throw new Error(INTEGRATION_CONNECT_ERROR); return receipt; }),
  });
}

export async function syncIntegrationConnections(
  clerkToken: RequestToken,
  computerGatewayUrl: string,
  serviceId?: string,
): Promise<void> {
  const directService = directIntegrationSyncService(serviceId);
  await fetchAuthenticatedJson({
    url: integrationUrl(computerGatewayUrl, "/api/integrations/sync", directService ? { service: directService } : undefined),
    token: clerkToken,
    schema: SyncIntegrationsResponseSchema,
    errorMessage: INTEGRATION_SYNC_ERROR,
    method: "POST",
  });
}

function integrationUrl(computerGatewayUrl: string, path: string, query?: Record<string, string>): string {
  try {
    return buildGatewayRequestUrl(computerGatewayUrl, path, query);
  } catch {
    throw new Error(INTEGRATIONS_UNAVAILABLE_ERROR);
  }
}
