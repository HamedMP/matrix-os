import { APP_OS_OPERATIONS, type AppOsOperation } from "@matrix-os/contracts/app-os";
import {
  PUBLIC_API_BINDINGS, PUBLIC_API_VERSION, SystemDescriptionSchema, type SystemDescription,
} from "@matrix-os/contracts/public-api";
import type { FeatureGate } from "./feature-gate.js";

const SAFE_VERSION = /^[A-Za-z0-9._+-]{1,64}$/;

/** `system.describe` on a gateway: bundle version, effective flags and the bound operations this gateway serves. */
export function createSystemDescriber(options: { gate: FeatureGate; version?: string }) {
  const version = options.version && SAFE_VERSION.test(options.version) ? options.version : "dev";
  const operations = Object.keys(PUBLIC_API_BINDINGS)
    .filter((name) => (APP_OS_OPERATIONS[name as keyof typeof APP_OS_OPERATIONS] as AppOsOperation).target === "gateway")
    .sort()
    .map((name) => ({ name, kind: APP_OS_OPERATIONS[name as keyof typeof APP_OS_OPERATIONS].kind }));
  return async (): Promise<SystemDescription> => {
    const snapshot = await options.gate.snapshot();
    return SystemDescriptionSchema.parse({
      apiVersion: PUBLIC_API_VERSION, server: "gateway", version,
      flags: snapshot.flags, flagSource: snapshot.source, operations,
    });
  };
}
