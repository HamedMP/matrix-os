// The platform renders distro/customer-vps/cloud-init.yaml, so factory host settings must reach host.env through it (spec 2730 "Provisioning").
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { loadCustomerVpsConfig } from "../../../packages/platform/src/customer-vps-config.js";
import { renderCloudInitTemplate } from "../../../packages/platform/src/customer-vps-cloud-init.js";
import { DEFAULT_CLOUD_INIT_TEMPLATE, buildHostConfig } from "../../../packages/platform/src/customer-vps-host-config.js";
import { SUPPORT_PUBLIC_KEY_FIXTURE } from "../support-public-key-fixture.js";
import { SECRET } from "./fixtures.js";

const vps = loadCustomerVpsConfig({ MATRIX_SUPPORT_SSH_PUBLIC_KEY: SUPPORT_PUBLIC_KEY_FIXTURE, PLATFORM_PORT: "9000", PLATFORM_SECRET: SECRET,
  HETZNER_API_TOKEN: "token", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "b", S3_ENDPOINT: "https://r2.example", R2_BUCKET: "matrixos-sync" });
const hostEnv = (template: string, input: { runtimeSlot: string; provisioningClass: "customer" | "factory" }) => renderCloudInitTemplate(template, buildHostConfig(
  vps, { clerkUserId: "user_owner", handle: "alice", developerTools: [], ...input }, "00000000-0000-4000-8000-000000002730", "r".repeat(64),
  "2026-11-01T01:00:00.000Z", "p".repeat(48), { imageVersion: "v1", hostBundleUrl: "https://bundles.example/v1.tar.gz" } as never, 1,
)).split("\n").map((line) => line.trim());

describe("factory settings in the production cloud-init", () => {
  // Fault: hired computers booted from the production template without the factory class or relay settings, so they never accepted work.
  it("writes the same factory lines as the built-in template", async () => {
    const production = await readFile("distro/customer-vps/cloud-init.yaml", "utf8");
    for (const input of [{ runtimeSlot: "f-ada", provisioningClass: "factory" }, { runtimeSlot: "primary", provisioningClass: "customer" }] as const) {
      const expected = hostEnv(DEFAULT_CLOUD_INIT_TEMPLATE, input).filter((line) => /^MATRIX_(FACTORY_|PROVISIONING_CLASS=)/.test(line));
      expect(hostEnv(production, input)).toEqual(expect.arrayContaining(expected));
    }
    expect(hostEnv(production, { runtimeSlot: "f-ada", provisioningClass: "factory" })).toContain("MATRIX_PROVISIONING_CLASS=factory");
  });
});
