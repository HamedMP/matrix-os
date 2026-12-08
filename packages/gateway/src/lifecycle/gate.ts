import { lifecycleFlagEnabled, type LifecycleFlag } from "@matrix-os/contracts/lifecycle";

/**
 * How WS-15 gateway routes read their flags (decision D25): WS-2's
 * `public-api.featureGate` port when it is provided (PostHog snapshot, kill
 * switches, MATRIX_FLAGS), read at request time; the MATRIX_FLAGS stub only
 * when the port is absent. Fails closed.
 */
export type FlagReader = (flag: string) => Promise<boolean>;

export async function lifecycleFlagOn(reader: FlagReader | undefined, env: NodeJS.ProcessEnv | undefined, flag: LifecycleFlag): Promise<boolean> {
  if (reader) {
    try {
      return await reader(flag);
    } catch (error: unknown) {
      console.warn("[lifecycle] feature gate unavailable", error instanceof Error ? error.name : typeof error);
      return false;
    }
  }
  return lifecycleFlagEnabled(flag, (env ?? process.env).MATRIX_FLAGS);
}
