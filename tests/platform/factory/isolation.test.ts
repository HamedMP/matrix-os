/**
 * Factory computer isolation (spec 2730 D1): per-machine secrets, and a
 * factory computer's host env never carries the owner's handle-wide token.
 */
import { describe, expect, it, vi } from "vitest";
import { assertMachineProviderMutationAllowed } from "../../../packages/platform/src/customer-vps-support.js";
import { renderCloudInitTemplate, loadCustomerVpsCloudInitTemplate } from "../../../packages/platform/src/customer-vps-cloud-init.js";
import { loadCustomerVpsConfig } from "../../../packages/platform/src/customer-vps-config.js";
import { DEFAULT_CLOUD_INIT_TEMPLATE, buildHostConfig } from "../../../packages/platform/src/customer-vps-host-config.js";
import {
  buildPlatformFactoryRelaySecret,
  buildPlatformFactoryRuntimeToken,
  buildPlatformRuntimeVerificationToken,
  buildPlatformVerificationToken,
} from "../../../packages/platform/src/platform-token.js";
import {
  FACTORY_PROVISIONING_CLASS,
  assertFactoryScope,
  buildFactoryMachineSecrets,
  factoryComputerRole,
  isFactoryMachine,
} from "../../../packages/platform/src/factory/isolation.js";
import { SUPPORT_PUBLIC_KEY_FIXTURE } from "../support-public-key-fixture.js";

const SECRET = "platform-secret";
const config = loadCustomerVpsConfig({
  MATRIX_SUPPORT_SSH_PUBLIC_KEY: SUPPORT_PUBLIC_KEY_FIXTURE,
  PLATFORM_PORT: "9000",
  PLATFORM_SECRET: SECRET,
  HETZNER_API_TOKEN: "token",
  S3_ACCESS_KEY_ID: "r2-access-key",
  S3_SECRET_ACCESS_KEY: "r2-secret-key",
  S3_ENDPOINT: "https://r2.example",
  R2_BUCKET: "matrixos-sync",
});
const bundleRef = { imageVersion: "v2026.11.01-abcdef0", hostBundleUrl: "https://app.matrix-os.com/system-bundles/v/x.tar.gz" };
const identity = { handle: "alice", machineId: "00000000-0000-4000-8000-000000002730", runtimeSlot: "f-ada" };

function render(template: string, runtimeSlot: string, provisioningClass?: "customer" | "preview" | "factory", epoch = 1) {
  const host = buildHostConfig(
    config,
    { clerkUserId: "user_owner", handle: "alice", runtimeSlot, developerTools: [], ...(provisioningClass ? { provisioningClass } : {}) },
    identity.machineId, "r".repeat(64), "2026-11-01T01:00:00.000Z", "p".repeat(48), bundleRef as never, epoch,
  );
  return renderCloudInitTemplate(template, host);
}
const envLines = (rendered: string) => rendered.split("\n").map((line) => line.trim()).filter(Boolean);

describe("per-machine factory secrets", () => {
  // Fault: two machines (or two epochs) share a secret, so rotating or retiring one leaves the other's bearer valid.
  it("derives distinct runtime and relay secrets per machine, slot and epoch", () => {
    const secrets = buildFactoryMachineSecrets(identity, SECRET, 1);
    expect(secrets.runtimeToken).toBe(buildPlatformFactoryRuntimeToken(identity, SECRET, 1));
    expect(secrets.relaySecret).toBe(buildPlatformFactoryRelaySecret(identity, SECRET, 1));
    const all = new Set([
      secrets.runtimeToken, secrets.relaySecret,
      buildFactoryMachineSecrets(identity, SECRET, 2).runtimeToken,
      buildFactoryMachineSecrets({ ...identity, machineId: "00000000-0000-4000-8000-000000002731" }, SECRET, 1).runtimeToken,
      buildFactoryMachineSecrets({ ...identity, runtimeSlot: "f-lin" }, SECRET, 1).runtimeToken,
      buildPlatformVerificationToken("alice", SECRET),
      buildPlatformRuntimeVerificationToken(identity, SECRET, 1),
    ]);
    expect(all.size).toBe(7);
  });
});

describe("factory host env", () => {
  // Fault: the factory computer receives the owner bearer that opens integrations and owner routes.
  it.each([
    ["the built-in template", async () => DEFAULT_CLOUD_INIT_TEMPLATE],
    ["the production template", () => loadCustomerVpsCloudInitTemplate()],
  ])("never writes the handle token into %s for a factory computer", async (_label, load) => {
    const rendered = render(await load(), identity.runtimeSlot, "factory", 3);
    const handleToken = buildPlatformVerificationToken("alice", SECRET);
    expect(rendered).not.toContain(handleToken);
    const secrets = buildFactoryMachineSecrets(identity, SECRET, 3);
    const lines = envLines(rendered);
    expect(lines).toContain(`UPGRADE_TOKEN=${secrets.runtimeToken}`);
    expect(lines).toContain(`MATRIX_AUTH_TOKEN=${secrets.runtimeToken}`);
  });

  // Fault: the runner cannot tell it is on a factory computer, or the deliver route has no secret to verify with.
  it("marks the factory class and writes the relay secret in the built-in template", () => {
    const lines = envLines(render(DEFAULT_CLOUD_INIT_TEMPLATE, identity.runtimeSlot, "factory"));
    const secrets = buildFactoryMachineSecrets(identity, SECRET, 1);
    expect(lines).toContain("MATRIX_PROVISIONING_CLASS=factory");
    expect(lines).toContain(`MATRIX_FACTORY_RELAY_SECRET=${secrets.relaySecret}`);
    expect(lines).toContain(`MATRIX_FACTORY_RUNTIME_TOKEN=${secrets.runtimeToken}`);
    expect(lines).toContain("MATRIX_COLLABORATION_DISABLED=1");
    expect(lines.join("\n")).not.toMatch(/\{\{[a-zA-Z0-9_]+\}\}/);
  });

  // Fault: the factory edit changes tokens for every other class.
  it.each([undefined, "customer", "preview"] as const)("keeps %s machines on the handle token", (provisioningClass) => {
    const lines = envLines(render(DEFAULT_CLOUD_INIT_TEMPLATE, "primary", provisioningClass));
    const handleToken = buildPlatformVerificationToken("alice", SECRET);
    expect(lines).toContain(`UPGRADE_TOKEN=${handleToken}`);
    expect(lines).toContain(`MATRIX_AUTH_TOKEN=${handleToken}`);
    expect(lines).toContain(`MATRIX_CODE_PROXY_TOKEN=${handleToken}`);
    expect(lines).not.toContain("MATRIX_PROVISIONING_CLASS=factory");
    expect(lines.join("\n")).not.toMatch(/\{\{[a-zA-Z0-9_]+\}\}/);
  });

  // Fault: the coordinator on the main computer cannot verify envelopes from its employees.
  it("gives only a customer main computer its relay secret and factory token", () => {
    const primary = { ...identity, runtimeSlot: "primary" };
    const mainLines = envLines(render(DEFAULT_CLOUD_INIT_TEMPLATE, "primary", "customer"));
    expect(mainLines).toContain(`MATRIX_FACTORY_RELAY_SECRET=${buildPlatformFactoryRelaySecret(primary, SECRET, 1)}`);
    expect(mainLines).toContain(`MATRIX_FACTORY_RUNTIME_TOKEN=${buildPlatformFactoryRuntimeToken(primary, SECRET, 1)}`);
    expect(render(DEFAULT_CLOUD_INIT_TEMPLATE, "extra", "customer")).not.toContain("MATRIX_FACTORY_RELAY_SECRET");
    expect(render(DEFAULT_CLOUD_INIT_TEMPLATE, "primary", "preview")).not.toContain("MATRIX_FACTORY_RELAY_SECRET");
  });
});

describe("factory scope", () => {
  // Fault: with Stripe billing on, the f-* slot has no subscription, so every accepted hire fails before its server exists.
  it("authorizes provider creation by the hire allowlist and cap, not a billing entitlement", async () => {
    const resolveBillingEntitlement = vi.fn(async () => null);
    const machine = { clerkUserId: "user_a", runtimeSlot: "f-ada-abc123", provisioningClass: FACTORY_PROVISIONING_CLASS, activationState: "authorized", prebillingIntentId: null };
    await expect(assertMachineProviderMutationAllowed({ resolveBillingEntitlement } as never, machine as never, "cpx42", new Date())).resolves.toBeUndefined();
    expect(resolveBillingEntitlement).not.toHaveBeenCalled();
  });
  const factory = { provisioningClass: FACTORY_PROVISIONING_CLASS, runtimeSlot: "f-ada" };
  const main = { provisioningClass: "customer", runtimeSlot: "primary" };
  const extra = { provisioningClass: "customer", runtimeSlot: "extra" };

  // Fault: an employee computer reaches main-only routes (Slack, Linear), or a non-factory secondary relays.
  it("allows factory computers only relay, GitHub token and lifecycle", () => {
    expect(isFactoryMachine(factory)).toBe(true);
    expect(isFactoryMachine(main)).toBe(false);
    expect(factoryComputerRole(factory)).toBe("employee");
    expect(factoryComputerRole(main)).toBe("coordinator");
    expect(factoryComputerRole(extra)).toBeNull();
    for (const route of ["relay", "github-token", "lifecycle"] as const) expect(assertFactoryScope(route, factory)).toBe(true);
    for (const route of ["linear-activity", "slack-post", "slack-react", "integrations", "sync-handle"] as const) {
      expect(assertFactoryScope(route, factory)).toBe(false);
    }
    for (const route of ["relay", "github-token", "linear-activity", "slack-post", "slack-react"] as const) {
      expect(assertFactoryScope(route, main)).toBe(true);
    }
    for (const route of ["relay", "github-token", "linear-activity"] as const) expect(assertFactoryScope(route, extra)).toBe(false);
  });
});
