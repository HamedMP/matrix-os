/**
 * The main computer asks the platform whether its owner may use the factory
 * (`GET /internal/factory/access`) with its runtime token: cached for a
 * minute, bounded, last answer kept on failure, unknown before any answer.
 */
import { describe, expect, it, vi } from "vitest";
import { FACTORY_ACCESS_CACHE_MS, createFactoryPlatformAccess } from "../../../../packages/gateway/src/factory/relay/platform-access.js";

function setup(responses: Array<Response | Error>) {
  let clock = 1_000_000;
  const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
    const next = responses.shift() ?? new Error("no response");
    if (next instanceof Error) throw next;
    return next;
  });
  const access = createFactoryPlatformAccess({
    platformUrl: "https://api.example.com", runtimeToken: "t".repeat(64), machineId: "m-main", slot: "primary",
    fetchImpl: fetchImpl as unknown as typeof fetch, now: () => clock, log: () => {},
  });
  return { access, fetchImpl, advance: (ms: number) => { clock += ms; } };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("createFactoryPlatformAccess", () => {
  // Fault: the check goes out unauthenticated, unbounded or redirectable, or every status call hits the platform.
  it("asks with the runtime identity and caches the answer for a minute", async () => {
    const { access, fetchImpl, advance } = setup([json({ enabled: true }), json({ enabled: false })]);
    expect(await access.enabled()).toBe(true);
    expect(await access.enabled()).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.example.com/internal/factory/access");
    expect(init?.headers).toMatchObject({ authorization: `Bearer ${"t".repeat(64)}`, "x-matrix-machine-id": "m-main", "x-matrix-runtime-slot": "primary" });
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    advance(FACTORY_ACCESS_CACHE_MS);
    expect(await access.enabled()).toBe(false);
  });

  // Fault: a platform blip flips the factory off for an enabled owner, or a garbage answer is trusted.
  it("keeps the last answer on failure and is unknown before the first one", async () => {
    const { access, advance } = setup([new Error("down"), json({ error: { code: "forbidden" } }, 403), json({ enabled: true }), json({ enabled: "yes" })]);
    expect(await access.enabled()).toBeNull();
    expect(await access.enabled()).toBeNull();
    expect(await access.enabled()).toBe(true);
    advance(FACTORY_ACCESS_CACHE_MS);
    expect(await access.enabled()).toBe(true);
  });
});
