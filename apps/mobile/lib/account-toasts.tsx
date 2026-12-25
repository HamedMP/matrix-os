import { createContext, use, useState, type ReactNode } from "react";

import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { useScopedToast } from "@/lib/use-scoped-toast";

type AccountToasts = ReturnType<typeof useScopedToast> & {
  /** The account and computer they are for. */
  scope: string;
};

const AccountToastsContext = createContext<AccountToasts | null>(null);

/**
 * Toasts for the signed-in account and its computer, held at the root of the
 * app: one stays when the screen that showed it closes, and goes with a
 * sign-out or another computer.
 */
export function AccountToastsProvider({ children }: { children: ReactNode }) {
  const { userId, computerKey } = useActiveGateway();
  const scope = `${userId} ${computerKey}`;
  const latest = { scope, ...useScopedToast(scope) };
  // The same object while the scope stays.
  const [toasts, setToasts] = useState<AccountToasts>(latest);
  if (toasts.scope !== scope) setToasts(latest);
  return <AccountToastsContext value={toasts}>{children}</AccountToastsContext>;
}

export function useAccountToasts(): AccountToasts {
  const toasts = use(AccountToastsContext);
  if (!toasts) throw new Error("useAccountToasts needs an AccountToastsProvider.");
  return toasts;
}
