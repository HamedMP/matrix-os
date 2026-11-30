/**
 * Posts agent activities through the platform's Linear activity proxy
 * (`POST /internal/factory/linear/activity`, main computer only) with this
 * computer's runtime token. 10 s timeout, no redirects, bounded response; a
 * failure is a coarse result (`transient` decides retry), never a throw.
 */
import {
  FACTORY_RUNTIME_HEADERS, FactoryLinearActivityResponseSchema, PLATFORM_FACTORY_PATHS,
} from "@matrix-os/contracts/factory";
import { cancelBody, readBoundedText } from "../bounded-body.js";

export type LinearActivityKind = "thought" | "action" | "elicitation" | "response" | "error";

export interface LinearActivityRequest {
  clientMessageId: string;
  organizationId: string;
  sessionId?: string;
  issueIdentifier?: string;
  kind: LinearActivityKind;
  body: string;
  /** The run in Control Tower for the session's external link. */
  externalUrl?: string;
}

export type LinearActivityResult =
  | { ok: true; sessionId: string; activityId: string | null }
  | { ok: false; transient: boolean };

export interface LinearActivityClient {
  post(request: LinearActivityRequest): Promise<LinearActivityResult>;
}

export const LINEAR_ACTIVITY_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 16 * 1024;
const warn = (message: string) => console.warn(`[factory-linear] ${message}`);

export function createLinearActivityClient(options: {
  platformUrl: string; runtimeToken: string; machineId: string; slot: string; fetchImpl?: typeof fetch;
}): LinearActivityClient {
  if (!options.platformUrl || !options.runtimeToken || !options.machineId || !options.slot) {
    throw new Error("Linear activity client is not configured");
  }
  const url = new URL(PLATFORM_FACTORY_PATHS.linearActivity, options.platformUrl).toString();
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    async post(request) {
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.runtimeToken}`,
            [FACTORY_RUNTIME_HEADERS.machineId]: options.machineId,
            [FACTORY_RUNTIME_HEADERS.runtimeSlot]: options.slot,
            "content-type": "application/json",
          },
          body: JSON.stringify(request),
          redirect: "error",
          signal: AbortSignal.timeout(LINEAR_ACTIVITY_TIMEOUT_MS),
        });
      } catch (error) {
        console.warn("[factory-linear] activity post failed", error instanceof Error ? error.name : "unknown");
        return { ok: false, transient: true };
      }
      if (!response.ok) {
        await cancelBody(response, warn);
        return { ok: false, transient: response.status === 429 || response.status >= 500 };
      }
      let text: string | null;
      try {
        text = await readBoundedText(response, MAX_RESPONSE_BYTES, warn);
      } catch (error) {
        // The body stream broke (timeout or reset) after the platform answered.
        warn(`activity response unreadable: ${error instanceof Error ? error.name : "unknown"}`);
        return { ok: false, transient: true };
      }
      if (text === null) return { ok: false, transient: false };
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return { ok: false, transient: true };
      }
      const result = FactoryLinearActivityResponseSchema.safeParse(parsed);
      if (!result.success) return { ok: false, transient: false };
      return { ok: true, sessionId: result.data.sessionId, activityId: result.data.activityId };
    },
  };
}
