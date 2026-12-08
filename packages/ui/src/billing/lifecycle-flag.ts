import { lifecycleFlagEnabled, type LifecycleFlag } from "@matrix-os/contracts/lifecycle";

/**
 * swarm-stub: client.flags.get(name) from WS-2 (2773 F2). Reads the host's
 * flag list with the WS-2 `MATRIX_FLAGS` rules (`all`, `-name`, parent chain);
 * the dev build passes `NEXT_PUBLIC_MATRIX_FLAGS` on Web. Unset means off.
 */
export function lifecycleFlagsOn(raw: string | undefined | null, flag: LifecycleFlag = "studio_v2_lifecycle"): boolean {
  return lifecycleFlagEnabled(flag, raw);
}
