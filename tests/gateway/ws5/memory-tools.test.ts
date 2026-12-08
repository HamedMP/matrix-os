import { afterEach, expect, it, vi } from "vitest";
import { memoryRecallHandler, memoryRememberHandler } from "../../../packages/kernel/src/tools/memory-tools.js";
import type { GatewayFetcher } from "../../../packages/kernel/src/tools/integration-gateway.js";

afterEach(() => vi.unstubAllEnvs());
const reply = (body: unknown, status = 200): GatewayFetcher => vi.fn(async () => new Response(JSON.stringify(body), { status })) as never;

// Fault: the model is told a fact was saved when the gateway refused it, or sees raw gateway errors.
it("reports a refusal as a tool error with the gateway's sentence, and a save as success", async () => {
  vi.stubEnv("MATRIX_AGENT_INTEGRATIONS_TOKEN", "a".repeat(64));
  const saved = await memoryRememberHandler({ content: "Prefers TypeScript" }, reply({ stored: true, text: "Remembered." }));
  expect(saved).toEqual({ content: [{ type: "text", text: "Remembered." }] });
  const refused = await memoryRememberHandler({ content: "x" }, reply({ stored: false, text: "The owner paused memory. Nothing was saved." }));
  expect(refused).toMatchObject({ isError: true, content: [{ text: "The owner paused memory. Nothing was saved." }] });
  const failed = await memoryRememberHandler({ content: "x" }, reply({ error: "Postgres exploded at /var/lib" }, 503));
  expect(JSON.stringify(failed)).not.toContain("Postgres");
  expect(failed.isError).toBe(true);
});

it("sends the scoped run bearer and lists recalled memories", async () => {
  vi.stubEnv("MATRIX_AGENT_INTEGRATIONS_TOKEN", "b".repeat(64));
  const fetcher = reply({ memories: [{ content: "Uses pnpm", pinned: true }, { content: "Lives in Sweden", pinned: false }] });
  const result = await memoryRecallHandler({ query: "tools" }, fetcher);
  expect(result.content[0]!.text).toBe("What the owner has told Matrix:\n- (pinned) Uses pnpm\n- Lives in Sweden");
  const [url, init] = (fetcher as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!;
  expect(url).toMatch(/\/api\/memory\/recall$/);
  expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${"b".repeat(64)}`);
  expect((await memoryRecallHandler({}, reply({ memories: [] }))).content[0]!.text).toBe("No memories match.");
});
