import {
  DISCOVERY_CONNECT_HREF,
  DISCOVERY_CONNECTOR_IDS,
  DISCOVERY_CONNECTOR_PURPOSES,
  DISCOVERY_VOICE_LABEL,
  type DiscoveryConnectorRow,
  type DiscoveryIntegrations,
  type DiscoverySettings,
  type DiscoverySso,
} from "@matrix-os/contracts/discovery";

/** swarm-stub: integrations status from WS-11/platform. Returns the ids of connected connectors. */
export interface DiscoveryIntegrationsPort {
  connected(): Promise<readonly string[]>;
}

/** swarm-stub: WS-11 `team.sso.status`. Read-only: WS-11 v1 only reports status. */
export interface DiscoverySsoPort {
  status(): Promise<{ enabled: boolean; requireForStaff: boolean }>;
}

/** swarm-stub: whether the WS-13 Slack route is on (no WS-13 flag id exists yet). Absent means off. */
export type DiscoverySlackAvailablePort = () => boolean | Promise<boolean>;

export interface IntegrationsStatusOptions {
  integrations?: DiscoveryIntegrationsPort | null;
  sso?: DiscoverySsoPort | null;
  slackAvailable?: DiscoverySlackAvailablePort | null;
  warn?: (event: string, error: unknown) => void;
  timeoutMs?: number;
}

export const INTEGRATIONS_STATUS_TIMEOUT_MS = 3_000;

/**
 * Public links always ask an outside respondent for an email code today: the platform's
 * link contract has no field to turn it off. The toggle is stored and handed to the links
 * port, and this stays true until the platform honours it.
 */
export const EMAIL_CODES_ALWAYS_REQUIRED = true;

/**
 * R38: connector, SSO and voice rows for the settings page. Every source is optional; a
 * missing, slow or failing one degrades to "missing" / "unknown" and never fails the page.
 */
export class IntegrationsStatus {
  private readonly warn: (event: string, error: unknown) => void;
  constructor(private readonly options: IntegrationsStatusOptions = {}) {
    this.warn = options.warn ?? ((event, error) => console.warn(`[discovery] ${event}`, error instanceof Error ? error.name : "UnknownError"));
  }

  private async read<T>(event: string, source: (() => T | Promise<T>) | null, fallback: T): Promise<T> {
    if (!source) return fallback;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), this.options.timeoutMs ?? INTEGRATIONS_STATUS_TIMEOUT_MS);
      });
      return await Promise.race([Promise.resolve().then(source), timeout]);
    } catch (error: unknown) {
      this.warn(event, error);
      return fallback;
    } finally {
      clearTimeout(timer);
    }
  }

  async get(settings: DiscoverySettings): Promise<DiscoveryIntegrations> {
    const { integrations, sso, slackAvailable } = this.options;
    const [connected, ssoStatus, slack] = await Promise.all([
      this.read<readonly string[]>("discovery_integrations_status_failed", integrations ? () => integrations.connected() : null, []),
      this.read<{ enabled: boolean; requireForStaff: boolean } | null>("discovery_sso_status_failed", sso ? () => sso.status() : null, null),
      this.read<boolean>("discovery_slack_status_failed", slackAvailable ? () => slackAvailable() : null, false),
    ]);
    const on = new Set(Array.isArray(connected) ? connected : []);
    const connectors = DISCOVERY_CONNECTOR_IDS
      .filter((id) => id !== "slack" || slack === true)
      .map((id): DiscoveryConnectorRow => on.has(id)
        ? { id, purpose: DISCOVERY_CONNECTOR_PURPOSES[id], status: "connected" }
        : { id, purpose: DISCOVERY_CONNECTOR_PURPOSES[id], status: "missing", connectHref: DISCOVERY_CONNECT_HREF });
    const ssoRow: DiscoverySso = ssoStatus
      ? { status: ssoStatus.enabled === true ? "on" : "off", requireForStaff: ssoStatus.requireForStaff === true, managedIn: "team_settings" }
      : { status: "unknown", requireForStaff: false, managedIn: "team_settings" };
    return {
      connectors,
      sso: ssoRow,
      outsideRespondents: { emailCodes: settings.emailCodesForOutsiders, alwaysRequired: EMAIL_CODES_ALWAYS_REQUIRED },
      voice: { label: DISCOVERY_VOICE_LABEL, persona: settings.voicePersona },
      settingsRevision: settings.revision,
    };
  }
}
