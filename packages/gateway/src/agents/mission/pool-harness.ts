/** Spawn records the executable name `agy`, while the account pool uses `antigravity`. */
export function poolHarnessId(harness: string | null): string | null {
  return harness === "agy" ? "antigravity" : harness;
}
