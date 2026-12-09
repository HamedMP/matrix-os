import { z } from "zod/v4";
import type { ProviderAllowanceWindow } from "@matrix-os/contracts";
import { boundedBody } from "../app-ai/hermes-http-body.js";

/** Issued by the local credential authority for this exact account and Code Assist project. */
export interface GeminiQuotaGrant {
  account: string;
  project: string;
  token: string;
  expiresAt: Date;
  isCurrent(): Promise<boolean>;
}

const ResponseSchema = z.object({ buckets: z.array(z.unknown()).max(256) });
const BucketSchema = z.object({
  modelId: z.string().min(1).max(40).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/),
  remainingFraction: z.number().finite().min(0).max(1),
  resetTime: z.iso.datetime({ offset: true }).nullish(),
});

export async function collectGeminiAllowance(grant: GeminiQuotaGrant, options: {
  fetch?: typeof fetch; now?: () => Date; signal?: AbortSignal;
} = {}): Promise<{account: string; asOf: string; windows: ProviderAllowanceWindow[]} | null> {
  const now = options.now ?? (() => new Date());
  const current = async () => +grant.expiresAt > +now() && await grant.isCurrent();
  const timeout = AbortSignal.timeout(5000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    if (!await current() || signal.aborted) return null;
    const response = await (options.fetch ?? fetch)("https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota", {
      method: "POST", headers: { Authorization: "Bearer " + grant.token, "Content-Type": "application/json" },
      body: JSON.stringify({ project: grant.project }), redirect: "error", signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const parsed = ResponseSchema.safeParse(JSON.parse(await boundedBody(response, signal, 64 * 1024)));
    if (!parsed.success) return null;
    const observed = now();
    // At most 256 source buckets. Several limits can apply to the same model.
    const windows = new Map<string, ProviderAllowanceWindow>();
    for (const raw of parsed.data.buckets) {
      const bucket = BucketSchema.safeParse(raw);
      if (!bucket.success) continue;
      const { modelId, remainingFraction, resetTime } = bucket.data;
      if (resetTime && Date.parse(resetTime) <= +observed) continue;
      const usedBasisPoints = Math.round((1 - remainingFraction) * 10_000);
      const previous = windows.get(modelId);
      if (!previous || usedBasisPoints > previous.usedBasisPoints) {
        windows.set(modelId, { id: modelId, label: modelId, usedBasisPoints,
          resetsAt: resetTime ? new Date(resetTime).toISOString() : null });
      }
    }
    if (!windows.size || !await current() || signal.aborted) return null;
    return { account: grant.account, asOf: observed.toISOString(),
      windows: [...windows.values()].sort((a, b) => b.usedBasisPoints - a.usedBasisPoints || a.id.localeCompare(b.id)).slice(0, 12) };
  } catch (error) {
    console.warn("[provider-settings] Gemini quota unavailable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}
