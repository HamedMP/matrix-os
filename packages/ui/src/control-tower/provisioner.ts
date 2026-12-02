import { FactoryComputerResponseSchema, FactoryErrorResponseSchema } from "@matrix-os/contracts/factory/client";
import { ControlTowerRequestError, FACTORY_COMPUTERS_PATH, type ControlTowerProvisioner } from "./client.js";

export interface PlatformProvisionerOptions {
  /** The platform origin (`https://app.matrix-os.com`). */
  origin: string;
  fetch: typeof globalThis.fetch;
  /**
   * `include` for the shell (Clerk session cookie). Electron Desktop leaves it
   * unset: its trusted core injects the device bearer at the network layer.
   */
  credentials?: RequestCredentials;
}

/** Provisioning can wait on the cloud provider; the platform answers within this. */
const PROVISION_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_CHARS = 64 * 1024;

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * `POST /api/auth/factory/computers` on the platform. Only the platform's
 * stable error codes reach the person (as fixed copy); everything else is the
 * generic line. A runtime token is never sent: the platform refuses them.
 */
export function createPlatformProvisioner(options: PlatformProvisionerOptions): ControlTowerProvisioner {
  const url = `${options.origin.replace(/\/+$/, "")}${FACTORY_COMPUTERS_PATH}`;
  return {
    async provisionComputer(input) {
      let response: Response;
      try {
        response = await options.fetch(url, {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json" },
          body: JSON.stringify(input),
          ...(options.credentials ? { credentials: options.credentials } : {}),
          cache: "no-store", redirect: "error", signal: AbortSignal.timeout(PROVISION_TIMEOUT_MS),
        });
      } catch (error: unknown) {
        console.warn("[control-tower] provisioning request failed:", errorName(error));
        throw new ControlTowerRequestError();
      }
      let payload: unknown;
      try {
        const text = await response.text();
        payload = text && text.length <= MAX_RESPONSE_CHARS ? JSON.parse(text) as unknown : undefined;
      } catch (error: unknown) {
        console.warn("[control-tower] provisioning response unreadable:", response.status, errorName(error));
      }
      if (!response.ok) {
        const failure = FactoryErrorResponseSchema.safeParse(payload);
        throw new ControlTowerRequestError(failure.success ? failure.data.error.code : null, response.status);
      }
      const parsed = FactoryComputerResponseSchema.safeParse(payload);
      if (!parsed.success) {
        console.warn("[control-tower] provisioning response did not match the contract", response.status);
        throw new ControlTowerRequestError(null, response.status);
      }
      return parsed.data;
    },
  };
}
