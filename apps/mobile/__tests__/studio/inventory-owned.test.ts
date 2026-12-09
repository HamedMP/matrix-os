const mockFetchComputers = jest.fn(async (..._args: unknown[]) => ({ items: [], hasMore: false, limit: 20, selectedSlot: null }));
jest.mock("@/lib/requests/computers", () => ({ fetchComputers: (...args: unknown[]) => mockFetchComputers(...args) }));
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ getToken: async () => "t" }) }));

import { defaultMobileClientDeps } from "../../lib/client";

describe("Studio inventory (Greptile #4134)", () => {
  it("asks for paired computers too", async () => {
    await defaultMobileClientDeps(async () => "t").listInventory("clerk-token");
    expect(mockFetchComputers).toHaveBeenCalledWith("clerk-token", { includeOwned: true });
  });
});
