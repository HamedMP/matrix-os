import { expect, it, vi } from "vitest";
import { createAssignedComputerRoutes } from "../../packages/platform/src/assigned-computer-routes.js";
import { createAssignedComputerProvisioner } from "@matrix-os/contracts/work-computer-host";
import { workComputerTarget } from "../../packages/gateway/src/work-computers/provider.js";

it("dispatches the approved, funded employee slot through the personal VPS service once per allocation call", async () => {
  const target = workComputerTarget("employee", "user_owner", "bot_employee", "org_example");
  const terms = { provider: "hosted", payer: "organization", payerId: "org_example", size: "cpx22", region: "fsn1",
    currency: "USD", period: "month", estimateMinor: 1200, capMinor: 1200, durationSeconds: null } as const;
  const provision = vi.fn(async () => ({ machineId: crypto.randomUUID(), status: "provisioning" as const, etaSeconds: 30 }));
  const provider = createAssignedComputerProvisioner({ personal: { provision }, funding: async () => ({ terms, handle: "employee-owner", clerkUserId: target.ownerId }) });
  const app = createAssignedComputerRoutes({ authenticate: async () => target.ownerId, currentMember: async () => true,
    provisioner: provider });
  const call = (action: unknown) => app.request("/internal/assigned-computers", { method: "POST",
    headers: { "content-type": "application/json", "x-matrix-handle": "employee-owner", authorization: "Bearer " + "x".repeat(64) },
    body: JSON.stringify(action) });
  expect((await call({ action: "price", target, payer: "organization" })).status).toBe(200);
  expect(provision).not.toHaveBeenCalled();
  expect((await call({ action: "allocate", target, terms: { ...terms, capMinor: 1300 }, approved: true })).status).not.toBe(200);
  expect((await call({ action: "allocate", target: { ...target, ownerId: "user_foreign" }, terms, approved: true })).status).toBe(403);
  expect((await call({ action: "allocate", target: { ...target, runtimeSlot: "primary" }, terms, approved: true })).status).not.toBe(200);
  expect(provision).not.toHaveBeenCalled();
  expect((await call({ action: "allocate", target, terms, approved: true })).status).toBe(200);
  expect(provision).toHaveBeenCalledWith({ clerkUserId: target.ownerId, handle: "employee-owner", runtimeSlot: target.runtimeSlot,
    serverType: "cpx22", location: "fsn1" }, { dispatch: "detached" });
});
