import type { PoolHarness } from "@matrix-os/contracts/ai-accounts";
import { createContext } from "react";

export interface AccountPoolNavigationRequest {
  pool: PoolHarness;
  consume(): void;
}

export const AccountPoolNavigationContext = createContext<AccountPoolNavigationRequest | null>(null);
export const AccountPoolTargetContext = createContext<PoolHarness | undefined>(undefined);
