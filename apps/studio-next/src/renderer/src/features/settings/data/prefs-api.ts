import { GithubDeveloperSetupOperationSchema, GithubDeveloperStatusSchema, type GithubDeveloperSetupOperation, type GithubDeveloperStatus } from "@matrix-os/contracts";
import { NotificationPreferencesSchema, type NotificationPreferences } from "@matrix-os/contracts/notifications";
import { VoicePreferencesSchema, type VoicePreferences, type VoicePreferencesPatch } from "@matrix-os/contracts/voice-preferences";
import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";
import { request, SettingsRequestError } from "./api";

/**
 * Owner preferences the Phase 1 Settings pages read and write on the Main computer's gateway.
 * Every call is a typed fetch with Zod at the boundary and a timeout (api.ts `request`).
 */

// ---- Notifications (17.1): `GET/PUT /api/notifications/preferences`, full replacement against the read revision.
const NotificationEnvelope = z.object({ preferences: NotificationPreferencesSchema });

export async function fetchNotificationPrefs(): Promise<NotificationPreferences> {
  return (await request("/api/notifications/preferences", NotificationEnvelope)).preferences;
}

export async function saveNotificationPrefs(next: NotificationPreferences): Promise<NotificationPreferences> {
  return (await request("/api/notifications/preferences", NotificationEnvelope, { method: "PUT", body: next })).preferences;
}

// ---- Voice (24.5): `GET /api/voice/preferences`, `PATCH` with If-Match: <revision>.
export function fetchVoicePrefs(): Promise<VoicePreferences> {
  return request("/api/voice/preferences", VoicePreferencesSchema);
}

export function patchVoicePrefs(revision: number, patch: VoicePreferencesPatch): Promise<VoicePreferences> {
  return request("/api/voice/preferences", VoicePreferencesSchema, { method: "PATCH", body: patch, headers: { "if-match": String(revision) } });
}

const VoiceCapabilitiesSchema = z.object({
  talk: z.object({
    status: z.string().max(40),
    personas: z.array(z.object({ id: z.string().max(40), label: z.string().max(40), tone: z.string().max(40) })).max(16),
    supportsSpeed: z.boolean().optional(),
  }).passthrough(),
  dictation: z.object({ cloudLive: z.boolean().optional() }).passthrough().optional(),
}).passthrough();
export type VoiceCapabilities = z.infer<typeof VoiceCapabilitiesSchema>;

export function fetchVoiceCapabilities(): Promise<VoiceCapabilities> {
  return request("/api/voice/capabilities", VoiceCapabilitiesSchema);
}

// ---- Git (GitHub developer access on the computer): `GET /api/github/status`, `POST /api/github/setup`.
export async function fetchGithubStatus(runtime?: string): Promise<GithubDeveloperStatus> {
  return request(`/api/github/status${runtimeQuery(runtime)}`, GithubDeveloperStatusSchema, { timeoutMs: 20_000 });
}

export async function startGithubSetup(runtime?: string): Promise<GithubDeveloperSetupOperation> {
  return request(`/api/github/setup${runtimeQuery(runtime)}`, GithubDeveloperSetupOperationSchema, { method: "POST", body: {} });
}

export async function fetchGithubSetup(id: string, runtime?: string): Promise<GithubDeveloperSetupOperation> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new SettingsRequestError(400, "invalid_request");
  return request(`/api/github/setup/${id}${runtimeQuery(runtime)}`, GithubDeveloperSetupOperationSchema);
}

export async function cancelGithubSetup(id: string, runtime?: string): Promise<GithubDeveloperSetupOperation> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new SettingsRequestError(400, "invalid_request");
  return request(`/api/github/setup/${id}/cancel${runtimeQuery(runtime)}`, GithubDeveloperSetupOperationSchema, { method: "POST", body: {} });
}

// ---- Installed harnesses per computer (`GET /api/agents`), for Orchestration's agent coverage.
const AgentsSchema = z.object({
  agents: z.array(z.object({
    id: z.string().max(40),
    displayName: z.string().max(60),
    /** Null while the computer is still checking (e.g. Pi): read as not installed unless installState says so. */
    installed: z.boolean().nullish(),
    installState: z.string().max(40).nullish(),
    version: z.string().max(200).nullish(),
  }).passthrough().transform((agent) => ({ id: agent.id, displayName: agent.displayName, installed: agent.installed === true || agent.installState === "installed" }))).max(32),
});
export type InstalledAgent = z.infer<typeof AgentsSchema>["agents"][number];
export const parseAgents = (value: unknown): InstalledAgent[] => AgentsSchema.parse(value).agents;

export async function fetchInstalledAgents(runtime?: string): Promise<InstalledAgent[]> {
  return (await request(`/api/agents${runtimeQuery(runtime)}`, AgentsSchema, { timeoutMs: 10_000 })).agents;
}

// ---- Connected apps (`GET /api/integrations`): which services are signed in under Connect apps.
const IntegrationListSchema = z.unknown();

/** Service ids with an active connection, lower-cased ("linear", "gitlab", "jira"). */
export async function fetchConnectedServices(): Promise<Set<string>> {
  return connectedServices(await request("/api/integrations", IntegrationListSchema, { timeoutMs: 10_000 }));
}

const ConnectedIntegration = z.object({ service: z.string().min(1).max(64), status: z.string().max(32).optional() }).passthrough();

export function connectedServices(value: unknown): Set<string> {
  const list = Array.isArray(value) ? value
    : value && typeof value === "object" && Array.isArray((value as { connections?: unknown }).connections) ? (value as { connections: unknown[] }).connections
    : value && typeof value === "object" && Array.isArray((value as { services?: unknown }).services) ? (value as { services: unknown[] }).services
    : [];
  const out = new Set<string>();
  for (const candidate of list.slice(0, 200)) {
    const parsed = ConnectedIntegration.safeParse(candidate);
    if (!parsed.success) continue;
    const status = parsed.data.status ?? "active";
    if (status === "active" || status === "connected") out.add(parsed.data.service.toLowerCase());
  }
  return out;
}

// ---- Gateway operations by name (`POST /api/v1/<op>`), for operations this branch's contracts don't list yet.
const OpEnvelope = z.object({ ok: z.boolean(), result: z.unknown().optional(), error: z.object({ code: z.string().max(80) }).passthrough().optional() });

export async function callOp<T>(name: string, input: unknown, schema: z.ZodType<T>): Promise<T> {
  if (!/^[a-z][a-zA-Z]*(\.[a-z][a-zA-Z]*){1,3}$/.test(name)) throw new SettingsRequestError(400, "invalid_request");
  const response = await fetch(`/api/v1/${name}`, {
    method: "POST",
    headers: { authorization: `Bearer ${await currentBearer()}`, "content-type": "application/json" },
    body: JSON.stringify(input ?? {}),
    signal: AbortSignal.timeout(15_000),
  });
  const json: unknown = await response.json().catch((error: unknown) => {
    console.warn("[settings] non-JSON operation response", name, response.status, error instanceof Error ? error.name : typeof error);
    return null;
  });
  const envelope = OpEnvelope.safeParse(json);
  if (!response.ok || !envelope.success || !envelope.data.ok) {
    throw new SettingsRequestError(response.status, envelope.success ? envelope.data.error?.code ?? "unavailable" : response.status === 404 ? "not_found" : "unavailable");
  }
  const parsed = schema.safeParse(envelope.data.result);
  if (!parsed.success) {
    console.error("[settings] unexpected operation result", name, parsed.error.issues.slice(0, 3));
    throw new SettingsRequestError(response.status, "invalid_response");
  }
  return parsed.data;
}

function runtimeQuery(runtime?: string): string {
  if (!runtime || runtime === "primary") return "";
  if (!/^[a-z0-9-]{1,64}$/.test(runtime)) throw new SettingsRequestError(400, "invalid_request");
  return `?runtime=${runtime}`;
}

/** True when the failure means "this computer doesn't serve that yet" rather than a passing outage. */
export function isMissingRoute(error: unknown): boolean {
  return error instanceof SettingsRequestError && (error.status === 404 || error.code === "not_found");
}
