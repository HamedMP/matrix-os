jest.mock("@/lib/storage", () => ({
  HOSTED_GATEWAY_URL: "https://app.matrix-os.com",
  getSelectedGatewayConnection: jest.fn(),
}));

import { getSelectedGatewayConnection } from "@/lib/storage";
import { fetchActiveComputer, fetchComputers } from "@/lib/requests/computers";

const computer = {
  handle: "studio-mac",
  runtimeSlot: "primary",
  label: "Main Computer",
  availability: "available" as const,
  kind: "customer" as const,
  versionLabel: "dev",
  gatewayPath: "/vm/studio-mac",
  capabilities: ["matrixComputerInventoryV1"],
};

describe("computer requests", () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.mocked(getSelectedGatewayConnection).mockResolvedValue({
      id: "matrix-os-hosted:primary:studio-mac",
      url: "https://app.matrix-os.com/vm/studio-mac",
      runtimeSlot: "primary",
      name: "Studio Mac",
      addedAt: 1,
    });
  });

  it("fetches and validates the authenticated computer inventory", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        items: [computer],
        selectedSlot: "primary",
        hasMore: false,
        limit: 20,
      }),
    } as unknown as Response);

    await expect(fetchComputers("clerk-token")).resolves.toMatchObject({
      items: [computer],
      selectedSlot: "primary",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/api/auth/computers?include=owned",
      expect.objectContaining({
        headers: { Authorization: "Bearer clerk-token" },
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("returns the selected computer for reuse by authenticated surfaces", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        items: [computer],
        selectedSlot: "primary",
        hasMore: false,
        limit: 20,
      }),
    } as unknown as Response);

    await expect(fetchActiveComputer("clerk-token")).resolves.toEqual(computer);
  });

  it("finds the selected owned computer so a phone can stay on a connected server (spec 2707 G3)", async () => {
    const ownedComputer = {
      ...computer,
      runtimeSlot: "owned-0a1b2c3d",
      label: "Home lab",
      kind: "owned" as const,
      gatewayPath: "/vm/studio-mac?runtime=owned-0a1b2c3d",
    };
    jest.mocked(getSelectedGatewayConnection).mockResolvedValue({
      id: "matrix-os-hosted:owned-0a1b2c3d:studio-mac",
      url: "https://app.matrix-os.com/vm/studio-mac?runtime=owned-0a1b2c3d",
      runtimeSlot: "owned-0a1b2c3d",
      name: "Home lab",
      addedAt: 1,
    });
    jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({ items: [computer, ownedComputer], selectedSlot: null, hasMore: false, limit: 20 }),
    } as unknown as Response);

    await expect(fetchActiveComputer("clerk-token")).resolves.toEqual(ownedComputer);
  });

  it("rejects malformed server responses with a safe error", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({ items: [{ label: "Broken" }] }),
    } as unknown as Response);

    await expect(fetchComputers("clerk-token")).rejects.toThrow("Computers unavailable. Try again.");
  });
});
