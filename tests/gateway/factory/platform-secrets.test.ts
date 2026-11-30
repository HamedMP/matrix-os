/**
 * Rollout for main computers installed before the factory (spec 2730): when
 * host env has no MATRIX_FACTORY_RUNTIME_TOKEN / MATRIX_FACTORY_RELAY_SECRET,
 * the coordinator fetches them once at startup with its handle token and keeps
 * them in memory. Factory computers, other slots and local mode never fetch.
 */
import { describe, expect, it, vi } from "vitest";
import { resolveFactoryStartupEnv } from "../../../packages/gateway/src/server/factory-platform-secrets.js";

const quiet = () => undefined;
const HANDLE_TOKEN = "h".repeat(64);
const RUNTIME = "a".repeat(64);
const RELAY = "b".repeat(64);
const MAIN_ENV = {
  MATRIX_RUNTIME_SLOT: "primary", MATRIX_MACHINE_ID: "m-main", PLATFORM_INTERNAL_URL: "https://platform.example",
  UPGRADE_TOKEN: HANDLE_TOKEN, MATRIX_AUTH_TOKEN: HANDLE_TOKEN, MATRIX_HANDLE: "alice",
};

function platform(response: () => Response | Promise<Response>) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response());
}
const ok = () => new Response(JSON.stringify({ runtimeToken: RUNTIME, relaySecret: RELAY, runtimeTokenEpoch: 1 }), {
  status: 200, headers: { "content-type": "application/json" },
});

describe("coordinator secrets at startup", () => {
  // Fault: an existing main computer stays without relay settings until a host re-render.
  it("fetches the secrets with the handle token when host env predates the factory", async () => {
    const fetchImpl = platform(ok);
    const env = await resolveFactoryStartupEnv(MAIN_ENV, { fetchImpl, log: quiet });
    expect(env).toMatchObject({
      role: "coordinator", slot: "primary",
      platform: { platformUrl: "https://platform.example", runtimeToken: RUNTIME, relaySecret: RELAY, machineId: "m-main", slot: "primary" },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://platform.example/internal/factory/coordinator-secrets");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.headers).toMatchObject({
      authorization: `Bearer ${HANDLE_TOKEN}`, "x-matrix-machine-id": "m-main", "x-matrix-runtime-slot": "primary",
    });
  });

  // Fault: a computer that already has its secrets (re-rendered host env) calls the platform anyway.
  it("uses host env secrets without calling the platform", async () => {
    const fetchImpl = platform(ok);
    const env = await resolveFactoryStartupEnv(
      { ...MAIN_ENV, MATRIX_FACTORY_RUNTIME_TOKEN: "c".repeat(64), MATRIX_FACTORY_RELAY_SECRET: "d".repeat(64) },
      { fetchImpl, log: quiet },
    );
    expect(env).toMatchObject({ role: "coordinator", platform: { runtimeToken: "c".repeat(64), relaySecret: "d".repeat(64) } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  // Fault: a factory computer, a secondary computer, or a development gateway asks for coordinator secrets.
  it.each([
    ["a factory computer", { ...MAIN_ENV, MATRIX_RUNTIME_SLOT: "f-ada", MATRIX_PROVISIONING_CLASS: "factory" }],
    ["a factory computer claiming the primary slot", { ...MAIN_ENV, MATRIX_PROVISIONING_CLASS: "factory" }],
    ["a secondary computer", { ...MAIN_ENV, MATRIX_RUNTIME_SLOT: "laptop-2" }],
    ["a gateway without a slot", { ...MAIN_ENV, MATRIX_RUNTIME_SLOT: undefined }],
    ["a gateway without a handle token", { ...MAIN_ENV, UPGRADE_TOKEN: undefined, MATRIX_AUTH_TOKEN: undefined }],
    ["a gateway without a platform", { ...MAIN_ENV, PLATFORM_INTERNAL_URL: undefined }],
  ])("never fetches on %s", async (_name, env) => {
    const fetchImpl = platform(ok);
    await resolveFactoryStartupEnv(env, { fetchImpl, log: quiet });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  // Fault: a platform outage, refusal or malformed answer crashes startup or installs bad secrets.
  it.each([
    ["a refusal", () => new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 401 })],
    ["a malformed body", () => new Response(JSON.stringify({ runtimeToken: "x", relaySecret: RELAY, runtimeTokenEpoch: 1 }), { status: 200 })],
    ["non-JSON", () => new Response("<html>", { status: 200 })],
    ["an oversized body", () => new Response(JSON.stringify({ pad: "x".repeat(10_000) }), { status: 200 })],
    ["a network failure", () => Promise.reject(new TypeError("fetch failed"))],
  ])("keeps the coordinator without relay settings on %s", async (_name, response) => {
    const log = vi.fn();
    const env = await resolveFactoryStartupEnv(MAIN_ENV, { fetchImpl: platform(response), log });
    expect(env).toEqual({ role: "coordinator", slot: "primary", platform: null, localEmployees: null });
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]![0])).not.toContain(HANDLE_TOKEN);
  });
});
