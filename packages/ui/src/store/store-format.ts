/** "2.1k", "18k": compact install counts for tiles and rows. */
export function formatInstalls(count: number): string {
  if (count >= 1000) return `${(count / 1000).toFixed(count >= 10_000 ? 0 : 1).replace(/\.0$/, "")}k`;
  return String(count);
}
