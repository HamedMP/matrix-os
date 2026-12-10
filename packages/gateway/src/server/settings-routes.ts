/** Register the owner's settings, Get started (spec 635) and OS-view state routes. */
import { startUsageHistory } from "../ai-usage/history-service.js";
import type { FundedAiRuntimeConfig } from "../funded-ai-credential-manager.js";
import { bindMatrixCreditReader, type MatrixCreditReader } from "../ai-usage/credit-reader.js";
import {createAiUsageRoutes} from "../ai-usage/routes.js";
import type { Context, Hono } from "hono";
import { createGetStartedBotNameClient } from "../get-started/bot-names-client.js";
import { createGetStartedBotStatus, createGetStartedBots } from "../get-started/bots.js";
import { createOsViewStateRoutes } from "../os-view-state/routes.js";
import { createGetStartedRoutes } from "../routes/get-started.js";

export function createOwnerUsageSources(options: {
  db: Parameters<typeof startUsageHistory>[0]["db"] | null | undefined;
  owner?: string;
  home: string;
  historyEnabled: boolean;
  funding: FundedAiRuntimeConfig | null | undefined;
}) {
  const { db, owner, home, historyEnabled, funding } = options;
  return {
    usageHistoryEnabled: historyEnabled,
    usageHistory: historyEnabled && db && owner ? startUsageHistory({ db, owner, home }) : undefined,
    matrixCredit: bindMatrixCreditReader(funding),
  };
}

export interface SettingsRouteOptions {
  app: Hono;
  homePath: string;
  runtimeOwnerId?: string;
  settingsRoutes: Hono;
  usageHistory?: { read(timeZone?: string): Promise<unknown> };
  usageHistoryEnabled?: boolean;
  matrixCredit?: MatrixCreditReader;
  /** MATRIX_GET_STARTED_ENABLED=true. The platform sets it on new computers; the surfaces' PostHog flag decides who sees the wizard. */
  getStartedEnabled: boolean;
  getOwnerId(c: Context): string | null;
  botServices: Parameters<typeof createGetStartedBots>[0] | null | undefined;
  /** Null when the owner database is not configured. */
  osViewState: Parameters<typeof createOsViewStateRoutes>[0] | null;
}

export function registerSettingsRoutes({ app, homePath, runtimeOwnerId, usageHistory, usageHistoryEnabled, matrixCredit, settingsRoutes, getStartedEnabled, getOwnerId, botServices, osViewState }: SettingsRouteOptions): void {
  app.route("/",createAiUsageRoutes({homePath,runtimeOwnerId,getOwnerId,history:usageHistory,enabled:usageHistoryEnabled,matrixCredit}));
  // Spec 636: name suggestions come from the platform over this computer's machine bearer.
  const botNames = createGetStartedBotNameClient({
    platformUrl: process.env.PLATFORM_INTERNAL_URL,
    token: process.env.UPGRADE_TOKEN,
    handle: process.env.MATRIX_HANDLE,
  });
  // Mounted before /api/settings so the general settings routes never shadow it.
  app.route("/api/settings/get-started", createGetStartedRoutes({
    homePath,
    enabled: getStartedEnabled,
    getOwnerId,
    ...(botServices ? { ensureBot: createGetStartedBots(botServices), botStatus: createGetStartedBotStatus(botServices) } : {}),
    ...(botNames ? { suggestBotNames: botNames.suggest } : {}),
  }));
  app.route("/api/settings", settingsRoutes);
  if (osViewState) {
    app.route("/api/os-view-state", createOsViewStateRoutes(osViewState));
  } else {
    app.all("/api/os-view-state", (c) => c.json({ error: "OS-view state is not configured" }, 503));
  }
}
