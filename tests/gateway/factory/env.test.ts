import { describe, expect, it } from "vitest";
import {
  FactoryLocalModeRefusedError, assertFactoryStartupEnv, resolveFactoryEnv,
} from "../../../packages/gateway/src/server/factory-env.js";

const quiet = () => undefined;

describe("factory local test mode at startup", () => {
  it.each([
    ["production", { NODE_ENV: "production", MATRIX_FACTORY_LOCAL_EMPLOYEES: "1" }],
    ["a customer computer", { NODE_ENV: "development", MATRIX_HANDLE: "hamed", MATRIX_FACTORY_LOCAL_EMPLOYEES: "1" }],
    ["a provisioned computer", { NODE_ENV: "development", MATRIX_PROVISIONING_CLASS: "standard", MATRIX_FACTORY_LOCAL_EMPLOYEES: "1" }],
    ["a factory computer", { NODE_ENV: "development", MATRIX_PROVISIONING_CLASS: "factory", MATRIX_FACTORY_LOCAL_EMPLOYEES: "1" }],
  ])("refuses MATRIX_FACTORY_LOCAL_EMPLOYEES on %s instead of continuing without it", (_name, env) => {
    expect(() => assertFactoryStartupEnv(env)).toThrow(FactoryLocalModeRefusedError);
    expect(() => resolveFactoryEnv(env, quiet)).toThrow(FactoryLocalModeRefusedError);
    expect(() => assertFactoryStartupEnv(env)).toThrow(/MATRIX_FACTORY_LOCAL_EMPLOYEES/);
  });

  it("allows the flag on a development gateway and ignores it when unset", () => {
    expect(() => assertFactoryStartupEnv({ NODE_ENV: "development", MATRIX_FACTORY_LOCAL_EMPLOYEES: "1" })).not.toThrow();
    expect(() => assertFactoryStartupEnv({ NODE_ENV: "production", MATRIX_HANDLE: "hamed" })).not.toThrow();
    expect(() => assertFactoryStartupEnv({ NODE_ENV: "production", MATRIX_FACTORY_LOCAL_EMPLOYEES: "0" })).not.toThrow();
    expect(resolveFactoryEnv({ NODE_ENV: "development", MATRIX_FACTORY_LOCAL_EMPLOYEES: "1" }, quiet))
      .toMatchObject({ role: "coordinator", localEmployees: { devGithubToken: null } });
  });
});

describe("factory local test mode on preview computers", () => {
  // Fault detected: a preview VPS (production build, platform handle) could not try the loop without a
  // hand-edited host.env, or a customer/factory computer that looked like a preview turned local mode on.
  const preview = { NODE_ENV: "production", MATRIX_HANDLE: "pr-3828", MATRIX_PREVIEW_RUNTIME: "true" };

  it("turns local employees on by default on a preview computer, whatever its slot", () => {
    expect(resolveFactoryEnv({ ...preview, MATRIX_RUNTIME_SLOT: "pr-3828" }, quiet))
      .toMatchObject({ role: "coordinator", slot: "pr-3828", platform: null, localEmployees: { devGithubToken: null } });
    expect(resolveFactoryEnv(preview, quiet)).toMatchObject({ role: "coordinator", slot: "primary", localEmployees: {} });
  });

  it("allows the explicit flag and the preview provisioning classes", () => {
    for (const env of [
      { ...preview, MATRIX_FACTORY_LOCAL_EMPLOYEES: "1" },
      { NODE_ENV: "production", MATRIX_HANDLE: "hamed", MATRIX_PROVISIONING_CLASS: "preview", MATRIX_FACTORY_LOCAL_EMPLOYEES: "1" },
      { NODE_ENV: "production", MATRIX_HANDLE: "hamed", MATRIX_PROVISIONING_CLASS: "private-preview" },
    ]) {
      expect(() => assertFactoryStartupEnv(env)).not.toThrow();
      expect(resolveFactoryEnv(env, quiet)).toMatchObject({ role: "coordinator", localEmployees: {} });
    }
  });

  it("lets a preview computer opt out with MATRIX_FACTORY_LOCAL_EMPLOYEES=0", () => {
    expect(resolveFactoryEnv({ ...preview, MATRIX_FACTORY_LOCAL_EMPLOYEES: "0" }, quiet)).toMatchObject({ role: "coordinator", localEmployees: null });
    expect(resolveFactoryEnv({ ...preview, MATRIX_RUNTIME_SLOT: "pr-3828", MATRIX_FACTORY_LOCAL_EMPLOYEES: "0" }, quiet))
      .toEqual({ role: "off", reason: "not_primary" });
  });

  it.each([
    ["a customer computer marked as a preview", { ...preview, MATRIX_PROVISIONING_CLASS: "customer", MATRIX_FACTORY_LOCAL_EMPLOYEES: "1" }],
    ["a factory computer marked as a preview", { ...preview, MATRIX_PROVISIONING_CLASS: "factory", MATRIX_FACTORY_LOCAL_EMPLOYEES: "1" }],
  ])("still refuses the flag on %s", (_name, env) => {
    expect(() => assertFactoryStartupEnv(env)).toThrow(FactoryLocalModeRefusedError);
  });

  it("never turns local mode on by default for customer or factory computers", () => {
    expect(resolveFactoryEnv({ ...preview, MATRIX_PROVISIONING_CLASS: "customer" }, quiet)).toMatchObject({ localEmployees: null });
    expect(resolveFactoryEnv({ ...preview, MATRIX_PROVISIONING_CLASS: "factory" }, quiet)).toEqual({ role: "off", reason: "runner_unconfigured" });
    expect(resolveFactoryEnv({ NODE_ENV: "production", MATRIX_HANDLE: "hamed" }, quiet)).toMatchObject({ localEmployees: null });
  });
});
