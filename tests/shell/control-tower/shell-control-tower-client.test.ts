import { describe, expect, it, vi } from "vitest";
import { createClerkSessionProvisioner } from "../../../shell/src/components/control-tower/shell-control-tower-client";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("shell Control Tower provisioner", () => {
  it("posts to the platform with the Clerk session cookie, never a bearer token, and parses the contract", async () => {
    const fetch = vi.fn(async () => json({ machineId: "m_ada", runtimeSlot: "factory-ada", status: "provisioning", duplicate: false }));
    const provisioner = createClerkSessionProvisioner({ origin: "https://app.matrix-os.com", fetch });
    await expect(provisioner.provisionComputer({ clientRequestId: "hire_abcdef12", employeeName: "Ada" }))
      .resolves.toMatchObject({ runtimeSlot: "factory-ada" });
    const [url, init] = fetch.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://app.matrix-os.com/api/auth/factory/computers");
    expect(init.credentials).toBe("include");
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init.headers).get("authorization")).toBeNull();
    expect(JSON.parse(String(init.body))).toMatchObject({ clientRequestId: "hire_abcdef12", employeeName: "Ada" });
  });

  it("maps refusals to fixed copy and hides anything else", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json({ error: { code: "factory_computer_limit" } }, 409))
      .mockResolvedValueOnce(json({ error: "Hetzner API: server_limit_exceeded" }, 502))
      .mockResolvedValueOnce(json({ machineId: 7 }));
    const provisioner = createClerkSessionProvisioner({ origin: "https://app.matrix-os.com", fetch });
    const input = { clientRequestId: "hire_abcdef12", employeeName: "Ada" };
    await expect(provisioner.provisionComputer(input)).rejects.toMatchObject({ message: "You have reached the factory computer limit." });
    await expect(provisioner.provisionComputer(input)).rejects.toMatchObject({ message: "Something went wrong in the factory." });
    await expect(provisioner.provisionComputer(input)).rejects.toMatchObject({ message: "Something went wrong in the factory." });
  });
});
