import type { RabbitRow } from "./mobile.js";

const usd = (microUsd: number) => `$${(microUsd / 1_000_000).toFixed(2)}`;

/** The M6.1 card's top-right amount ("$0.40"); null when nothing was measured today. */
export function rabbitCardSpend(row: Pick<RabbitRow, "spendMicroUsd">): string | null {
  return row.spendMicroUsd === null ? null : usd(row.spendMicroUsd);
}

/** The M6.1 subtitle: "5 rabbits · 2 working · 1 needs you · $4.40 today"; zero or unknown parts are left out. */
export function rabbitGallerySummary(rows: readonly Pick<RabbitRow, "state" | "spendMicroUsd">[]): string {
  if (rows.length === 0) return "No rabbits yet";
  const parts = [`${rows.length} ${rows.length === 1 ? "rabbit" : "rabbits"}`];
  const working = rows.filter((row) => row.state === "working").length;
  const needsYou = rows.filter((row) => row.state === "needs_you").length;
  const measured = rows.filter((row) => row.spendMicroUsd !== null);
  if (working > 0) parts.push(`${working} working`);
  if (needsYou > 0) parts.push(`${needsYou} ${needsYou === 1 ? "needs" : "need"} you`);
  if (measured.length > 0) parts.push(`${usd(measured.reduce((sum, row) => sum + (row.spendMicroUsd ?? 0), 0))} today`);
  return parts.join(" · ");
}
