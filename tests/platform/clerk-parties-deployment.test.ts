import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { loadClerkPartiesConfig } from "../../packages/platform/src/clerk-parties.js";

const workflow = readFileSync(resolve(".github/workflows/platform-cloud-run.yml"), "utf8");
const deploy = YAML.parse(workflow).jobs.deploy;
const check = /case "\$\{CLERK_AUTHORIZED_PARTIES_MODE:-watch\}" in[\s\S]*?separated by commas[^\n]*\n[^\n]*exit 1\n\s*fi/.exec(workflow)?.[0];

function deployable(mode: string, list: string): boolean {
  expect(check).toBeTypeOf("string");
  return spawnSync("bash", ["-euc", check!], { env: { PATH: process.env.PATH, CLERK_AUTHORIZED_PARTIES_MODE: mode, CLERK_AUTHORIZED_PARTIES: list } }).status === 0;
}

describe("deploying the Clerk sign-in page setting", () => {
  it("watches unless the deployment variable says otherwise and hands both values to the platform", () => {
    expect(deploy.env.CLERK_AUTHORIZED_PARTIES_MODE).toBe("${{ vars.CLERK_AUTHORIZED_PARTIES_MODE || 'watch' }}");
    expect(workflow).toContain("|CLERK_AUTHORIZED_PARTIES_MODE=${CLERK_AUTHORIZED_PARTIES_MODE}|CLERK_AUTHORIZED_PARTIES=${CLERK_AUTHORIZED_PARTIES}|");
  });

  it.each(["", "https://partner.example", "https://partner.example,https://two.example:8443"])("deploys a usable list %j, which the platform can enforce", list => {
    expect(deployable("watch", list)).toBe(true);
    expect(deployable("enforce", list)).toBe(true);
    expect(loadClerkPartiesConfig({ CLERK_AUTHORIZED_PARTIES_MODE: "enforce", CLERK_AUTHORIZED_PARTIES: list }).unusable).toBe(0);
  });

  it.each([["enforced", ""], ["off", ""], ["watch", "https://*.example"], ["watch", "https://partner.example/"], ["enforce", ","], ["enforce", "https://a.example|X=1"]])(
    "stops before deploying mode %j with list %j", (mode, list) => {
      expect(deployable(mode, list)).toBe(false);
    });
});
