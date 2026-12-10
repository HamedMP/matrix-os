import {
  hasCompletedIntegrationConnection, isValidConnectionId, parseAvailableIntegrations, parseConnectedIntegrations, parseIntegrationConnectResponse,
  type AvailableIntegration, type ConnectedIntegration,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { request, SettingsRequestError } from "./api";

/**
 * 3g.4 Connect apps (`3048:12110`) on the Main computer's gateway, which proxies the platform's
 * integration broker: what can be connected, what is connected, start a connection (an HTTPS consent
 * page opened outside Studio), and disconnect. Parsing reuses the shared contract helpers.
 */
const Any = z.unknown();

export async function fetchAvailableApps(): Promise<AvailableIntegration[]> {
  return parseAvailableIntegrations(await request("/api/integrations/available", Any, { timeoutMs: 10_000 }));
}

export async function fetchConnectedApps(): Promise<ConnectedIntegration[]> {
  return parseConnectedIntegrations(await request("/api/integrations", Any, { timeoutMs: 10_000 }));
}

export async function startConnect(service: string): Promise<string> {
  if (!/^[a-z0-9_-]{1,64}$/.test(service)) throw new SettingsRequestError(400, "invalid_request");
  const started = parseIntegrationConnectResponse(await request("/api/integrations/connect", Any, { method: "POST", body: { service }, timeoutMs: 15_000 }));
  if (!started) throw new SettingsRequestError(502, "invalid_response");
  return started.url;
}

export async function disconnectApp(id: string): Promise<void> {
  if (!isValidConnectionId(id)) throw new SettingsRequestError(400, "invalid_request");
  await request(`/api/integrations/${encodeURIComponent(id)}`, Any, { method: "DELETE", timeoutMs: 10_000 });
}

/** Figma's "Popular" order; the rest follow by name. */
const POPULAR = ["gmail", "google_calendar", "github", "linear", "notion", "slack", "google_drive", "jira"];

/** Connected first (the Connected card), then what can still be connected, filtered by the search. */
export function appLists(available: readonly AvailableIntegration[], connected: readonly ConnectedIntegration[], query: string): {
  connected: { app: AvailableIntegration; connection: ConnectedIntegration }[];
  popular: AvailableIntegration[];
} {
  const needle = query.trim().toLowerCase();
  const matches = (app: AvailableIntegration) => !needle || app.name.toLowerCase().includes(needle) || app.id.includes(needle) || app.category.toLowerCase().includes(needle);
  const byId = new Map(available.map((app) => [app.id, app]));
  const live = connected.filter((connection) => connection.status === "active" || connection.status === "connected");
  const connectedRows = live.map((connection) => ({ connection, app: byId.get(connection.service) ?? { id: connection.service, name: connection.service, category: "other" } }))
    .filter((row) => matches(row.app));
  const taken = new Set(live.map((connection) => connection.service));
  const rank = (app: AvailableIntegration) => { const at = POPULAR.indexOf(app.id); return at === -1 ? POPULAR.length : at; };
  const popular = available.filter((app) => !taken.has(app.id) && matches(app))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .slice(0, needle ? 40 : 6);
  return { connected: connectedRows, popular };
}

/** Waits for a new or renewed connection of `service` after consent (2 s polls, up to 3 min). */
export async function waitForConnection(service: string, before: readonly ConnectedIntegration[], signal: AbortSignal): Promise<boolean> {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline && !signal.aborted) {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    if (signal.aborted) return false;
    try {
      if (hasCompletedIntegrationConnection(before, service, await fetchConnectedApps())) return true;
    } catch (error: unknown) {
      console.warn("[settings] connect poll failed", error instanceof Error ? error.message : typeof error);
    }
  }
  return false;
}
