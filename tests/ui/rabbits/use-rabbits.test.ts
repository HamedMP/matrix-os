import { afterEach, describe, expect, it } from "vitest";
import { MATRIX_RABBIT_ID } from "../../../packages/contracts/src/rabbits/index.js";
import { createRabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { fetchRabbitSlices, mergeRabbitSlices, type RabbitSlice } from "../../../packages/ui/src/rabbits/use-rabbits.js";
import { createRabbitHarness, OWNER } from "../../gateway/rabbits/support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

/** Transport-level fake for a computer: the real gateway routes, in process. */
function gatewayFetch(h: Harness): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://computer.local");
    return h.request(`${url.pathname}${url.search}`, { signal: init?.signal ?? null, user: OWNER });
  }) as typeof fetch;
}
const hangingFetch: typeof fetch = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
  init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
})) as typeof fetch;

describe("rabbit gallery fan-out across computers", () => {
  it("follows the cursor so a computer's later rabbits appear", async () => {
    harness = await createRabbitHarness();
    for (let index = 0; index < 3; index += 1) await harness.createAgent(OWNER, `Rabbit ${index}`, index + 1);
    const live = createRabbitsClient({ fetch: gatewayFetch(harness) });
    // Pages of two, to cross page boundaries with a small fixture.
    const paged = { ...live, list: (query: { cursor?: string } = {}, signal?: AbortSignal) => live.list({ ...query, limit: 2 }, signal) };
    const [slice] = await fetchRabbitSlices([{ id: "main", label: "Main", client: paged }], new Map());
    expect(slice!.rabbits).toHaveLength(4);
  });

  it("parses real gateway output and marks only the unreachable computer", async () => {
    harness = await createRabbitHarness();
    await harness.createAgent(OWNER, "Pixel", 1);
    const computers = [
      { id: "main", label: "Main", client: createRabbitsClient({ fetch: gatewayFetch(harness) }) },
      { id: "lab", label: "Lab", client: createRabbitsClient({ fetch: hangingFetch, timeoutMs: 50 }) },
    ];
    const slices = await fetchRabbitSlices(computers, new Map());
    expect(slices.map((slice) => [slice.computerId, slice.state, slice.error])).toEqual([["main", "ready", undefined], ["lab", "error", "timeout"]]);
    expect(mergeRabbitSlices(slices).map((rabbit) => rabbit.name)).toEqual(["The rabbit", "Pixel"]);
  });

  it("keeps a computer's earlier rabbits, marked stale, when its next fetch fails", async () => {
    harness = await createRabbitHarness();
    await harness.createAgent(OWNER, "Pixel", 1);
    const live = createRabbitsClient({ fetch: gatewayFetch(harness) });
    const [first] = await fetchRabbitSlices([{ id: "main", label: "Main", client: live }], new Map());
    const previous = new Map<string, RabbitSlice>([["main", first!]]);
    const [second] = await fetchRabbitSlices([{ id: "main", label: "Main", client: createRabbitsClient({ fetch: hangingFetch, timeoutMs: 20 }) }], previous);
    expect(second).toMatchObject({ state: "ready", stale: true, error: "timeout" });
    expect(second!.rabbits.map((rabbit) => rabbit.rabbitId)[0]).toBe(MATRIX_RABBIT_ID);
  });

  it("surfaces the gateway's flag-off answer as a typed error, not an empty gallery", async () => {
    harness = await createRabbitHarness({ env: { MATRIX_FLAGS: "" } });
    const [slice] = await fetchRabbitSlices([{ id: "main", label: "Main", client: createRabbitsClient({ fetch: gatewayFetch(harness) }) }], new Map());
    expect(slice).toMatchObject({ state: "error", error: "unavailable", rabbits: [] });
  });

  it("never runs more than 6 computers at once", async () => {
    let inFlight = 0;
    let peak = 0;
    const slow = createRabbitsClient({
      fetch: (async () => {
        inFlight += 1; peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return new Response(JSON.stringify({ rabbits: [], nextCursor: null, asOf: new Date().toISOString() }), { status: 200 });
      }) as typeof fetch,
    });
    const computers = Array.from({ length: 10 }, (_, index) => ({ id: `c${index}`, label: `C${index}`, client: slow }));
    const slices = await fetchRabbitSlices(computers, new Map());
    expect(slices).toHaveLength(10);
    expect(peak).toBe(6);
  });
});
