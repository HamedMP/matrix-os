import { GoogleAuth } from "google-auth-library";
import type { GuardianConfig } from "../config.js";
import type { GuardianToolSources } from "./tools.js";

const LOGGING_READ_SCOPE = "https://www.googleapis.com/auth/logging.read";

/** Application Default Credentials access token for Cloud Logging reads. */
export function createGoogleAccessTokenProvider(): () => Promise<string> {
  const auth = new GoogleAuth({ scopes: [LOGGING_READ_SCOPE] });
  return async () => {
    const token = await auth.getAccessToken();
    if (!token) throw new Error("no Google access token");
    return token;
  };
}

type SourceConfig = Pick<GuardianConfig, "posthogAppHost" | "posthogPersonalApiKey" | "posthogProjectId" | "gcpProjectId" | "loki">;

/** Data sources for the diagnosis tools; a source is left out unless its configuration is complete. */
export function toolSourcesFromConfig(
  config: SourceConfig,
  options: { getAccessToken?: () => Promise<string>; fetchImpl?: typeof fetch } = {},
): GuardianToolSources {
  const sources: GuardianToolSources = {};
  if (options.fetchImpl) sources.fetchImpl = options.fetchImpl;
  if (config.posthogPersonalApiKey && config.posthogProjectId) {
    sources.posthog = { host: config.posthogAppHost, apiKey: config.posthogPersonalApiKey, projectId: config.posthogProjectId };
  }
  if (config.gcpProjectId) {
    sources.cloudLogging = { projectId: config.gcpProjectId, getAccessToken: options.getAccessToken ?? createGoogleAccessTokenProvider() };
  }
  if (config.loki) sources.loki = config.loki;
  return sources;
}
