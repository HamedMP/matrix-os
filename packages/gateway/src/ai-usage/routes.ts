import { Hono, type Context } from "hono";
import { z } from "zod/v4";
import { scanUsageRoots, usageRoots } from "@matrix-os/contracts/ai-usage/node";
import { CreditUsageIntervalSchema, knownUsageTimeZone, UsageExportSchema } from "@matrix-os/contracts/ai-usage";
import type { MatrixCreditReader } from "./credit-reader.js";

const querySchema = z.strictObject({
  timeZone: z.string().refine(knownUsageTimeZone).optional(),
  creditFrom: z.iso.date().optional(),
  creditThrough: z.iso.date().optional(),
});
/** Only the configured computer owner may inspect its local coding history. */
export function createAiUsageRoutes(options: {
  homePath: string;
  matrixCredit?: MatrixCreditReader;
  runtimeOwnerId?: string;
  getOwnerId(c: Context): string | null;
  scan?: typeof scanUsageRoots;
  history?: { read(timeZone?: string): Promise<unknown> };
  /** False while collection is not rolled out here; clients then use the owner export, as on older computers. */
  enabled?: boolean;
}) {
  const routes = new Hono();
  let pending: ReturnType<typeof scanUsageRoots> | null = null;
  const scan = options.scan ?? scanUsageRoots;
  async function scanOnce() {
    const task = pending ?? scan(usageRoots(options.homePath), AbortSignal.timeout(60_000));
    pending = task;
    try {
      return await task;
    } finally {
      if (pending === task) pending = null;
    }
  }
  routes.get("/api/ai-usage", async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      const owner = options.getOwnerId(c);
      if (!owner) return c.json({ error: "Sign in to view usage" }, 401);
      if (!options.runtimeOwnerId || !options.homePath)
        return c.json({ error: "Usage unavailable" }, 503);
      if (owner !== options.runtimeOwnerId)
        return c.json({ error: "Usage unavailable" }, 403);
      if (options.enabled === false)
        return c.json({ error: "Usage history is not enabled" }, 404);
      const raw = Object.entries(c.req.queries());
      const query = querySchema.safeParse(
        Object.fromEntries(raw.map(([key, values]) => [key, values[0]])),
      );
      if (!query.success || raw.some(([, values]) => values.length !== 1))
        return c.json({ error: "Invalid usage request" }, 400);
      const { timeZone, creditFrom, creditThrough } = query.data;
      const interval = CreditUsageIntervalSchema.safeParse({ fromDay: creditFrom, throughDay: creditThrough, timeZone: timeZone ?? "UTC" });
      if ((creditFrom || creditThrough) && !interval.success) return c.json({ error: "Invalid usage request" }, 400);
      if (!options.history && !options.scan) return c.json({ error: "Usage unavailable" }, 503);
      const report = options.history ? await options.history.read(timeZone) : await scanOnce();
      if (!interval.success) return c.json(report);
      const credit = options.matrixCredit;
      let matrixCredit = null;
      if (credit?.ownerId === owner) {
        try {
          matrixCredit = await credit.read(interval.data, AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(5_000)]));
        } catch (error: unknown) {
          console.warn("[ai-usage] credit ledger unavailable", error instanceof Error ? error.name : "UnknownError");
        }
      }
      return c.json({ ...UsageExportSchema.parse(report), matrixCredit });
    } catch (error: unknown) {
      console.warn(
        "[ai-usage] scan unavailable",
        error instanceof Error ? error.name : "UnknownError",
      );
      return c.json({ error: "Usage unavailable" }, 503);
    }
  });
  return routes;
}
