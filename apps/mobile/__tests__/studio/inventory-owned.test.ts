import { HOSTED_GATEWAY_URL } from "../../lib/storage";

jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ getToken: async () => "t" }) }));

import { defaultMobileClientDeps } from "../../lib/client";

describe("Studio inventory (Greptile #4134)", () => {
  const original = global.fetch;
  afterEach(() => { global.fetch = original; });

  it("asks for paired computers too", async () => {
    const fetchMock = jest.fn(async () => new Response(JSON.stringify({ items: [], hasMore: false, limit: 20, selectedSlot: null }), { status: 200, headers: { "Content-Type": "application/json" } }));
    global.fetch = fetchMock as unknown as typeof fetch;
    await defaultMobileClientDeps(async () => "t").listInventory("clerk-token");
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe(`${HOSTED_GATEWAY_URL}/api/auth/computers?include=owned`);
  });
});
