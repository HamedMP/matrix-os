import { createContext, use, type ReactNode } from "react";

import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { useScopedToast } from "@/lib/use-scoped-toast";

type AccountToasts = ReturnType<typeof useScopedToast>;

const AccountToastsContext = createContext<AccountToasts | null>(null);

/**
 * Toasts for the signed-in account and its computer, held at the root of the
 * app: one stays when the screen that showed it closes, and goes with a
 * sign-out or another computer.
 */
export function AccountToastsProvider({ children }: { children: ReactNode }) {
  const { userId, computerKey } = useActiveGateway();
  const toasts = useScopedToast(`${userId} ${computerKey}`);
  return <AccountToastsContext value={toasts}>{children}</AccountToastsContext>;
}

export function useAccountToasts(): AccountToasts {
  const toasts = use(AccountToastsContext);
  if (!toasts) throw new Error("useAccountToasts needs an AccountToastsProvider.");
  return toasts;
}
