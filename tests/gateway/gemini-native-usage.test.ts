import { expect, it, vi } from "vitest";
import { collectGeminiAllowance } from "../../packages/gateway/src/ai-providers/gemini-native-usage.js";

const now = new Date("2026-12-09T15:00:00Z");
const identity = { account: "fixture-account", project: "fixture-project", token: "fixture-token",
  expiresAt: new Date(+now + 60_000), isCurrent: async () => true };

it("reports the most constrained bucket per Gemini model on the verified account and omits unreported values", async () => {
  const fetcher = vi.fn(async () => Response.json({ buckets: [
    { modelId: "gemini-pro", remainingFraction: 0.8 }, { modelId: "gemini-pro", remainingFraction: 0.25, resetTime: "2026-12-10T00:00:00Z" },
    { modelId: "gemini-flash", remainingFraction: 1 }, { modelId: "gemini-empty", remainingAmount: "42" },
    { modelId: "stale", remainingFraction: 0, resetTime: now.toISOString() },
  ] }));
  const result = await collectGeminiAllowance(identity, { fetch: fetcher, now: () => now });
  expect(result).toEqual({ account: identity.account, asOf: now.toISOString(), windows: [
    { id: "gemini-pro", label: "gemini-pro", usedBasisPoints: 7500, resetsAt: "2026-12-10T00:00:00.000Z" },
    { id: "gemini-flash", label: "gemini-flash", usedBasisPoints: 0, resetsAt: null },
  ] });
  expect(fetcher).toHaveBeenCalledWith("https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota",
    expect.objectContaining({ method: "POST", redirect: "error", body: JSON.stringify({project: identity.project}) }));
});

it("drops a late reply on account change and never sends an expired grant", async () => {
  let current = true;
  const fetcher = vi.fn(async () => {
    current = false;
    return Response.json({ buckets: [{ modelId: "gemini-pro", remainingFraction: 0 }] });
  });
  expect(await collectGeminiAllowance({ ...identity, isCurrent: async () => current }, { fetch: fetcher, now: () => now })).toBeNull();
  expect(await collectGeminiAllowance({ ...identity, expiresAt: now }, { fetch: fetcher, now: () => now })).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
