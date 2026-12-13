"use client";

import "posthog-js/dist/conversations";
import posthog from "posthog-js";
import { toast } from "sonner";
import {
  getPostHogClientConfig,
  resolvePostHogClientApiHost,
} from "@matrix-os/observability/client";
import {
  buildSupportChatProperties,
  type SupportChatProperties,
} from "@matrix-os/contracts";
import { subscribePostHogFlag, type FeatureFlagSource } from "@matrix-os/ui/feature-flags";
import { redactJoinCodesBeforeSend } from "@/components/organization/redact-join-code";
import { buildClientErrorReport, type ClientErrorProperties } from "./client-error-report";
import { getGatewayUrl } from "./gateway";
import { getMarketingAttributionProperties } from "./marketing-attribution";
import { slackDevOAuthHandle } from "./slack-dev-oauth-privacy";

type ClientProperties = ClientErrorProperties;
type PostHogInitOptions = Parameters<typeof posthog.init>[1];
type PostHogLogLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal";
type PostHogWithLogger = typeof posthog & {
  logger?: Partial<Record<PostHogLogLevel, (message: string, properties?: Record<string, string | number | boolean>) => void>>;
};

const config = getPostHogClientConfig({
  NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN,
  NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
  NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
  NEXT_PUBLIC_POSTHOG_API_HOST: process.env.NEXT_PUBLIC_POSTHOG_API_HOST ?? "/relay",
});
const CLIENT_ERROR_REPORT_TIMEOUT_MS = 10_000;
const SUPPORT_AVAILABILITY_TIMEOUT_MS = 10_000;
const SUPPORT_METADATA_TIMEOUT_MS = 2_000;
const POSTHOG_WIDGET_ID = "ph-conversations-widget-container";
const POSTHOG_LAUNCHER_SELECTOR = 'button[aria-label^="Open chat"]';
const POSTHOG_CLOSE_SELECTOR = 'button[aria-label="Close"]';
const LEGACY_POSTHOG_CONSENT_STORAGE_KEY = "matrix_posthog_cookie_consent";
// Replay kill switch. NEXT_PUBLIC_* is inlined at build time, so the build
// flag alone cannot stop replay during an incident. The layout additionally
// exposes the server's runtime POSTHOG_DISABLE_REPLAY env as a data
// attribute, so flipping the env and restarting matrix-shell suppresses
// replay without a rebuild.
const buildTimeReplayDisabled = Boolean(process.env.NEXT_PUBLIC_POSTHOG_DISABLE_REPLAY);

function isSessionReplayDisabled(): boolean {
  if (buildTimeReplayDisabled) return true;
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset.posthogDisableReplay === "1";
}
let initialized = false;

export function capturePostHogException(error: unknown, properties: ClientProperties = {}) {
  if (!config) return;
  try {
    if (!ensurePostHogInitialized(config)) return;
    posthog.captureException(error, sanitizeProperties(properties));
  } catch (err: unknown) {
    console.warn("[posthog] Failed to capture client exception:", err instanceof Error ? err.name : typeof err);
  }
}

export function reportClientError(error: unknown, properties: ClientProperties = {}) {
  if (typeof window === "undefined") return;

  try {
    const payload = buildClientErrorReport(error, properties, {
      path: `${window.location.pathname}${window.location.search}`,
      userAgent: window.navigator.userAgent,
      buildSha: process.env.NEXT_PUBLIC_MATRIX_BUILD_SHA,
    });

    if (!payload.errorId) return;

    void fetch(`${getGatewayUrl()}/api/client-errors`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      signal: AbortSignal.timeout(CLIENT_ERROR_REPORT_TIMEOUT_MS),
      body: JSON.stringify(payload),
    }).catch((err: unknown) => {
      console.warn("[client-error-log] Failed to report client error:", err instanceof Error ? err.name : typeof err);
    });
  } catch (err: unknown) {
    console.warn("[client-error-log] Failed to prepare client error report:", err instanceof Error ? err.name : typeof err);
  }
}

export function capturePostHogEvent(event: string, properties: ClientProperties = {}) {
  if (!config) return;
  try {
    if (!ensurePostHogInitialized(config)) return;
    posthog.capture(event, sanitizeProperties({
      ...getMarketingAttributionProperties(),
      ...properties,
    }));
  } catch (err: unknown) {
    console.warn("[posthog] Failed to capture client event:", err instanceof Error ? err.name : typeof err);
  }
}

export async function openShellSupport(currentConfig: typeof config = config): Promise<boolean> {
  if (!currentConfig) return reportSupportUnavailable();
  try {
    if (!ensurePostHogInitialized(currentConfig)) return false;
    const properties = await loadShellSupportProperties();
    applySupportChatProperties(properties);
    const deadline = Date.now() + SUPPORT_AVAILABILITY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (posthog.conversations.isAvailable()) {
        posthog.conversations.show();
        let closeButton = findPostHogButton(POSTHOG_CLOSE_SELECTOR);
        if (!closeButton) {
          const launcher = await waitForPostHogButton(POSTHOG_LAUNCHER_SELECTOR, deadline);
          if (!launcher) return reportSupportUnavailable();
          launcher.click();
          closeButton = await waitForPostHogButton(POSTHOG_CLOSE_SELECTOR, deadline);
        }
        if (!closeButton) return reportSupportUnavailable();
        posthog.capture("shell_support_chat_opened", properties);
        return true;
      }
      await new Promise((resolve) => globalThis.setTimeout(resolve, 100));
    }
    return reportSupportUnavailable();
  } catch (err: unknown) {
    console.warn("[posthog] Failed to open support chat:", err instanceof Error ? err.name : typeof err);
    return reportSupportUnavailable();
  }
}

function reportSupportUnavailable(): false {
  toast.error("Support chat is unavailable", {
    description: "Email support@matrix-os.com for help.",
  });
  return false;
}

async function loadShellSupportProperties(): Promise<SupportChatProperties> {
  let systemInfo: unknown;
  try {
    const response = await fetch(`${getGatewayUrl()}/api/system/info`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(SUPPORT_METADATA_TIMEOUT_MS),
    });
    if (response.ok) systemInfo = await response.json();
  } catch (err: unknown) {
    console.warn(
      "[posthog] Support runtime metadata unavailable:",
      err instanceof Error ? err.name : typeof err,
    );
  }
  return buildSupportChatProperties({ client: "web", systemInfo });
}

function applySupportChatProperties(properties: SupportChatProperties): void {
  if (!properties.matrix_bundle_version) posthog.unregister("matrix_bundle_version");
  posthog.unregister("matrix_desktop_version");
  posthog.register(properties);
  posthog.setPersonProperties(properties);
}

async function waitForPostHogButton(selector: string, deadline: number): Promise<HTMLButtonElement | null> {
  while (Date.now() < deadline) {
    const button = findPostHogButton(selector);
    if (button) return button;
    await new Promise((resolve) => globalThis.setTimeout(resolve, 50));
  }
  return null;
}

function findPostHogButton(selector: string): HTMLButtonElement | null {
  return document.getElementById(POSTHOG_WIDGET_ID)?.querySelector<HTMLButtonElement>(selector) ?? null;
}

export function isShellSupportOpen(): boolean {
  return typeof document !== "undefined" && findPostHogButton(POSTHOG_CLOSE_SELECTOR) !== null;
}

export function closeShellSupport(): void {
  findPostHogButton(POSTHOG_CLOSE_SELECTOR)?.click();
}

/** Notifies when the support panel may have opened or closed; observes only PostHog's own container. */
export function subscribeShellSupportPanel(onChange: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return () => undefined;
  const widgetObserver = new MutationObserver(onChange);
  let observed: HTMLElement | null = null;
  const attach = () => {
    const container = document.getElementById(POSTHOG_WIDGET_ID);
    if (container === observed) return;
    widgetObserver.disconnect();
    observed = container;
    if (container) widgetObserver.observe(container, { childList: true, subtree: true });
    onChange();
  };
  const bodyObserver = new MutationObserver(attach);
  bodyObserver.observe(document.body, { childList: true });
  attach();
  return () => {
    bodyObserver.disconnect();
    widgetObserver.disconnect();
  };
}

function closeSupportOnEscape(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.isComposing) return;
  const closeButton = findPostHogButton(POSTHOG_CLOSE_SELECTOR);
  if (!closeButton) return;
  event.preventDefault();
  event.stopPropagation();
  closeButton.click();
}

export function setPostHogPersonPropertiesOnce(
  properties: ClientProperties,
  currentConfig: typeof config = config,
) {
  if (!currentConfig) return;
  try {
    if (!ensurePostHogInitialized(currentConfig)) return;
    posthog.setPersonProperties({}, sanitizeProperties(properties));
  } catch (err: unknown) {
    console.warn(
      "[posthog] Failed to set first-touch person properties:",
      err instanceof Error ? err.name : typeof err,
    );
  }
}

export function capturePostHogLog(
  level: PostHogLogLevel,
  message: string,
  properties: ClientProperties = {},
) {
  if (!config) return;
  try {
    if (!ensurePostHogInitialized(config)) return;
    const sanitized = sanitizeProperties(properties);
    const logger = (posthog as PostHogWithLogger).logger?.[level];
    if (logger) {
      logger(message.slice(0, 240), sanitized);
      return;
    }
    posthog.capture("shell_log", {
      ...sanitized,
      level,
      message: message.slice(0, 240),
    });
  } catch (err: unknown) {
    console.warn("[posthog] Failed to capture client log:", err instanceof Error ? err.name : typeof err);
  }
}

export function identifyPostHogUser(
  distinctId: string,
  properties: ClientProperties = {},
  currentConfig: typeof config = config,
) {
  if (!currentConfig || !distinctId) return;
  try {
    if (!ensurePostHogInitialized(currentConfig)) return;
    posthog.identify(distinctId, sanitizeProperties(properties));
  } catch (err: unknown) {
    console.warn("[posthog] Failed to identify user:", err instanceof Error ? err.name : typeof err);
  }
}

export function resetPostHogIdentity(currentConfig: typeof config = config) {
  if (!currentConfig || !initialized || isSlackDevOAuthPage()) return;
  try {
    // Only reset provably identified sessions; resetting an anonymous session
    // would rotate its distinct id on every signed-out page load. If the
    // identity check is unavailable, skip the reset rather than risk it.
    const withIdentity = posthog as typeof posthog & { _isIdentified?: () => boolean };
    if (typeof withIdentity._isIdentified !== "function" || !withIdentity._isIdentified()) return;
    posthog.reset();
  } catch (err: unknown) {
    console.warn("[posthog] Failed to reset identity:", err instanceof Error ? err.name : typeof err);
  }
}

function isSlackDevOAuthPage(): boolean {
  return typeof window !== "undefined" && slackDevOAuthHandle(window.location) !== null;
}

function ensurePostHogInitialized(currentConfig: NonNullable<typeof config>): boolean {
  if (isSlackDevOAuthPage()) return false;
  initializeShellPostHog(currentConfig);
  return true;
}

export function initializeShellPostHog(
  currentConfig: typeof config = config,
) {
  if (!currentConfig || initialized || isSlackDevOAuthPage()) return;
  // The shell serves a same-origin PostHog proxy at /relay (see next.config
  // rewrites), so the relative api host stays first-party on whichever origin
  // serves the shell (app.matrix-os.com session routing, staging, local dev).
  const apiHost = resolvePostHogClientApiHost(currentConfig, { allowRelativeApiHost: true });
  posthog.init(currentConfig.token, {
    ...(apiHost ? { api_host: apiHost } : {}),
    ui_host: currentConfig.uiHost,
    defaults: "2026-01-30",
    capture_exceptions: true,
    before_send: redactJoinCodesBeforeSend,
    capture_dead_clicks: false,
    rageclick: false,
    // Masked session replay: all inputs masked, opt-in text masking via
    // [data-ph-mask], and sensitive surfaces (terminal, chat transcripts,
    // file listings) blocked entirely via the ph-no-capture class, which
    // posthog-js honors natively (blockClass default) -- the blockSelector
    // is set as well so the block survives a future blockClass override.
    disable_session_recording: isSessionReplayDisabled(),
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: "[data-ph-mask]",
      blockSelector: ".ph-no-capture",
      // API payloads can contain private workspace metadata outside the masked DOM.
      recordBody: false,
    },
    // Console output stays out of shell replays: the terminal and agent
    // surfaces can log tokens or session ids, and DOM blocking does not
    // cover console capture.
    enable_recording_console_log: false,
    debug: process.env.NODE_ENV === "development",
    logs: {
      captureConsoleLogs: false,
      serviceName: "matrix-shell",
      environment: process.env.NODE_ENV,
      serviceVersion: process.env.NEXT_PUBLIC_MATRIX_BUILD_SHA,
    },
  } as PostHogInitOptions);
  posthog.register(getMarketingAttributionProperties());
  migrateLegacyPostHogConsent();
  // Capture phase so the open support panel takes Escape before shell
  // window/launcher shortcuts underneath it.
  if (typeof window !== "undefined") window.addEventListener("keydown", closeSupportOnEscape, true);
  initialized = true;
}

/** The shell's PostHog flags; undefined in builds without a PostHog project, where the gateway decides. */
export function getShellFeatureFlagSource(currentConfig: typeof config = config): FeatureFlagSource | undefined {
  if (!currentConfig || isSlackDevOAuthPage()) return undefined;
  return {
    subscribe(key, listener) {
      try {
        initializeShellPostHog(currentConfig);
      } catch (err: unknown) {
        console.warn("[posthog] Failed to initialize for flags:", err instanceof Error ? err.name : typeof err);
        listener(undefined);
        return () => undefined;
      }
      return subscribePostHogFlag(posthog, key, listener);
    },
  };
}

function migrateLegacyPostHogConsent(): void {
  if (typeof window === "undefined") return;

  try {
    const legacyConsent = window.localStorage.getItem(LEGACY_POSTHOG_CONSENT_STORAGE_KEY);
    if (legacyConsent !== "accepted" && legacyConsent !== "declined") return;

    // The shell no longer uses the Matrix consent banner. Restore capture only
    // when that removed banner was the source of the opt-out; an opt-out with
    // no legacy marker may belong to a different privacy control.
    if (legacyConsent === "declined" && posthog.has_opted_out_capturing()) {
      posthog.opt_in_capturing({ captureEventName: false });
    }
    window.localStorage.removeItem(LEGACY_POSTHOG_CONSENT_STORAGE_KEY);
  } catch (err: unknown) {
    console.warn(
      "[posthog] Failed to migrate legacy consent:",
      err instanceof Error ? err.name : typeof err,
    );
  }
}

function sanitizeProperties(properties: ClientProperties): Record<string, string | number | boolean> {
  const sanitized: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined) continue;
    sanitized[key] = typeof value === "string" ? value.slice(0, 512) : value;
  }
  return sanitized;
}
