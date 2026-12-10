import { z } from "zod/v4";
import { FundedAiIdentitySchema } from "@matrix-os/contracts";
import { MatrixCreditUsageSchema, type CreditUsageInterval, type MatrixCreditUsage } from "@matrix-os/contracts/ai-usage";
import type { FundedAiRuntimeConfig } from "../funded-ai-credential-manager.js";
import { readBoundedFundedJson } from "../funded-ai-funding-summary-client.js";

const responseSchema = z.strictObject({ identity: FundedAiIdentitySchema, usage: MatrixCreditUsageSchema });

export interface MatrixCreditReader {
  ownerId: string;
  read(interval: CreditUsageInterval, signal: AbortSignal): Promise<MatrixCreditUsage>;
}

/** Uses only the runtime's authenticated ledger read endpoint. */
export function bindMatrixCreditReader(config: FundedAiRuntimeConfig | null | undefined, fetchFn: typeof fetch = fetch): MatrixCreditReader | undefined {
  if (!config) return undefined;
  const url = new URL(config.fundingSummaryUrl);
  url.pathname = url.pathname.replace(/\/funding-summary$/, "/credit-usage");
  return {
    ownerId: config.identity.ownerId,
    async read(interval, signal) {
      const response = await fetchFn(url, {
        method: "POST", redirect: "error", cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(config.requestTimeoutMs)]),
        headers: { authorization: `Bearer ${config.runtimeAuthToken}`, "content-type": "application/json" },
        body: JSON.stringify(interval),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Credit usage unavailable");
      }
      const { identity, usage: result } = responseSchema.parse(await readBoundedFundedJson(response));
      if (identity.ownerId !== config.identity.ownerId || identity.machineId !== config.identity.machineId
        || identity.runtimeSlot !== config.identity.runtimeSlot) throw new Error("Credit usage computer changed");
      if (result.fromDay !== interval.fromDay || result.throughDay !== interval.throughDay || result.timeZone !== interval.timeZone)
        throw new Error("Credit usage interval changed");
      return result;
    },
  };
}
