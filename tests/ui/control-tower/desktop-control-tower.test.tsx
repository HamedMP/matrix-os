// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createDesktopControlTowerClient } from "../../../desktop/src/renderer/src/features/control-tower/DesktopControlTower";
import { CONTROL_TOWER_DESKTOP_APP } from "../../../desktop/src/renderer/src/features/desktop-shell/desktop-apps";
import type { ApiClient } from "../../../desktop/src/renderer/src/lib/api";

const BASE = "https://app.matrix-os.com";
const STATUS = { available: true, code: null, role: "owner", localMode: false, integrations: { github: true, linear: true, slack: true } };

function fakeApi() {
  const fetchGateway = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/api/auth/factory/computers")
    ? { machineId: "m_1", runtimeSlot: "factory-ada", status: "provisioning", duplicate: false }
    : url.endsWith("/api/factory/employees") ? { employee: null } : STATUS), { status: 200 }));
  const forRuntime = vi.fn(() => ({ fetchGateway }) as unknown as ApiClient);
  return { api: { baseUrl: BASE, forRuntime } as unknown as ApiClient, forRuntime, fetchGateway };
}

describe("Electron Desktop Control Tower", () => {
  it("is offered as the canonical built-in path with the shipped icon", () => {
    expect(CONTROL_TOWER_DESKTOP_APP).toMatchObject({ path: "__control-tower__", name: "Control Tower" });
    expect(CONTROL_TOWER_DESKTOP_APP.iconUrl).toMatch(/control-tower|^data:image\/svg/);
  });

  it("talks to the main computer whichever computer is selected", async () => {
    const { api, forRuntime, fetchGateway } = fakeApi();
    const client = createDesktopControlTowerClient(api, { handle: "hamed", runtimeSlot: "primary" });
    await expect(client.getStatus()).resolves.toMatchObject({ role: "owner" });
    expect(forRuntime).toHaveBeenCalledWith("primary");
    expect(fetchGateway.mock.calls[0]![0]).toBe(`${BASE}/api/factory/status`);
  });

  // Fault detected: after switching Electron Desktop to an employee's computer, the bearer is bound
  // to that employee, so an unrouted primary request reached the employee instead of the coordinator.
  it("pins coordinator calls to the main computer's explicit route while an employee computer is selected", async () => {
    const { api, fetchGateway } = fakeApi();
    const client = createDesktopControlTowerClient(api, { handle: "hamed", runtimeSlot: "factory-ada" });
    await expect(client.getStatus()).resolves.toMatchObject({ role: "owner" });
    expect(fetchGateway.mock.calls[0]![0]).toBe(`${BASE}/vm/hamed/~runtime/primary/api/factory/status`);
  });

  it("provisions through the platform with the injected device credential, not a cookie", async () => {
    const { api, fetchGateway } = fakeApi();
    const client = createDesktopControlTowerClient(api, { handle: "hamed", runtimeSlot: "factory-ada" });
    // The fake gateway answers the registration with an invalid body, so the hire itself is refused after provisioning.
    await expect(client.hireEmployee({ name: "Ada", accessSource: "own_login", roles: [{ roleId: "engineer" }] })).rejects.toMatchObject({ name: "ControlTowerRequestError" });
    const [url, init] = fetchGateway.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/api/auth/factory/computers`);
    expect(init.credentials).toBeUndefined();
    expect(new Headers(init.headers).get("authorization")).toBeNull();
  });
});
