import { afterEach, expect, it, vi } from "vitest";
import { desktopMoveSignature } from "@matrix-os/contracts/work-computer-host";
import { assignedComputerRoutes } from "../../packages/platform/src/assigned-computer-startup.js";
import type { PlatformDB, UserMachineRecord } from "../../packages/platform/src/db.js";
import type { PlatformOrganizations } from "../../packages/platform/src/organizations/wiring.js";
import { buildPlatformVerificationToken } from "../../packages/platform/src/platform-token.js";

const { getUserMachine } = vi.hoisted(() => ({ getUserMachine: vi.fn() }));
vi.mock("../../packages/platform/src/db.js", () => ({ getUserMachine }));
vi.mock("../../packages/platform/src/core-repo/startup.js", () => ({
  createCoreRepoMachineAuthenticator: () => async () => "user_owner",
}));

const platformSecret = "fixture-platform-key";
const target = {
  machineId: "4e3666e8-868c-4291-bdd0-015fe1182cbb",
  clerkUserId: "user_owner",
  handle: "employee-machine",
  runtimeSlot: "employee-support",
  status: "running",
  provisioningClass: "customer",
  substrate: "vps",
  hetznerServerId: 123,
  publicIPv4: "192.0.2.10",
} satisfies Partial<UserMachineRecord>;

function requestMove(machine: Partial<UserMachineRecord>, expiresAt = new Date(Date.now() + 5000).toISOString()) {
  getUserMachine.mockResolvedValueOnce(machine);
  const forward = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", forward);
  const organizations = { projection: { isCurrentMember: async () => true } } as PlatformOrganizations;
  const app = assignedComputerRoutes({ db: {} as PlatformDB, env: {}, platformSecret, organizations });
  const input = {
    ownerId: "user_owner", organizationId: "org_example", machineId: target.machineId, runtimeSlot: target.runtimeSlot,
    mutationId: "dd08f01e-926e-4d5a-8ec8-56a86b5b69a1", revision: 1, icon: "chat", x: 25, y: 30, expiresAt,
  };
  return {
    forward, input,
    response: app.request("/internal/assigned-computers", {
      method: "POST",
      headers: { authorization: `Bearer ${"x".repeat(64)}`, "x-matrix-handle": "source-machine", "content-type": "application/json" },
      body: JSON.stringify({ action: "move", input }),
    }),
  };
}

afterEach(() => {
  getUserMachine.mockReset();
  vi.unstubAllGlobals();
});

it("forwards a signed desktop move to the registered Hetzner-backed VPS", async () => {
  const { forward, input, response } = requestMove(target);
  expect((await response).status).toBe(200);
  expect(getUserMachine).toHaveBeenCalledWith(expect.anything(), target.machineId);
  expect(forward).toHaveBeenCalledTimes(1);
  const [url, options] = forward.mock.calls[0]!;
  expect(url).toBe(`https://${target.publicIPv4}/api/internal/assigned-computers/desktop-move`);
  expect(options).toMatchObject({ method: "POST", redirect: "error", signal: expect.any(AbortSignal) });
  const body = String(options?.body);
  expect(JSON.parse(body)).toEqual(input);
  expect(new Headers(options?.headers).get("x-matrix-desktop-signature"))
    .toBe(desktopMoveSignature(buildPlatformVerificationToken(target.handle, platformSecret), body));
});

it.each([
  ["a VPS without a Hetzner server ID", { hetznerServerId: null }],
  ["a metal machine", { substrate: "metal" }],
  ["a different owner", { clerkUserId: "user_other" }],
  ["a different slot", { runtimeSlot: "primary" }],
  ["a machine that is still provisioning", { status: "provisioning" }],
  ["a preview machine", { provisioningClass: "preview" }],
  ["a private address", { publicIPv4: "10.0.0.2" }],
] satisfies [string, Partial<UserMachineRecord>][])("refuses to forward to %s", async (_reason, overrides) => {
  const { forward, response } = requestMove({ ...target, ...overrides });
  expect((await response).status).toBe(503);
  expect(forward).not.toHaveBeenCalled();
});

it("refuses to forward an expired move", async () => {
  const { forward, response } = requestMove(target, "2025-01-01T00:00:00.000Z");
  expect((await response).status).toBe(503);
  expect(forward).not.toHaveBeenCalled();
});
