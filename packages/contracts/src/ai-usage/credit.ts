import { z } from "zod/v4";

export function knownUsageTimeZone(zone: string): boolean {
  if (!/^[A-Za-z0-9_+/-]{1,80}$/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch (error: unknown) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

const interval = z.strictObject({
  fromDay: z.iso.date(), throughDay: z.iso.date(), timeZone: z.string().refine(knownUsageTimeZone),
});
const validSpan = (value: z.infer<typeof interval>) => {
  const days = (Date.parse(value.throughDay) - Date.parse(value.fromDay)) / 86_400_000;
  return days >= 0 && days < 366;
};
export const CreditUsageIntervalSchema = interval.refine(validSpan);
export type CreditUsageInterval = z.infer<typeof CreditUsageIntervalSchema>;
/** Settled promotional and add-on debits on this computer in the requested calendar days. */
export const MatrixCreditUsageSchema = interval.extend({
  spentMicrousd: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  asOf: z.iso.datetime({ offset: true }),
}).refine(validSpan);
export type MatrixCreditUsage = z.infer<typeof MatrixCreditUsageSchema>;
