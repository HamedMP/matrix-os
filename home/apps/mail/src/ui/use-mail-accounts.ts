/**
 * Finds the connected Gmail and Outlook accounts and builds one provider per
 * account. The status drives the onboarding, loading and error states.
 */
import { useCallback, useEffect, useState } from "react";
import { listMailAccounts } from "../../../_shared/office-accounts/accounts";
import { createMailProvider } from "../../../_shared/office-accounts/mail";
import { toProviderError } from "../../../_shared/office-accounts/types/mail";
import type { MailAccountEntry } from "../model";

export type AccountsStatus =
  | { kind: "loading" }
  /** `comingSoon`: Outlook mailboxes waiting for direct Microsoft Graph (spec 2788 MAIL-8). */
  | { kind: "ready"; entries: MailAccountEntry[]; comingSoon?: string[] }
  /** Only Outlook mailboxes are connected, and Outlook mail is not on yet (MAIL-8). */
  | { kind: "outlook_soon"; labels: string[] }
  /** Integrations work, but no mailbox is connected. */
  | { kind: "empty" }
  /** This host offers no integrations to the app. */
  | { kind: "unavailable" }
  | { kind: "error" };

export type AccountsLoader = () => Promise<MailAccountEntry[]>;

/**
 * Outlook mail runs through direct Microsoft Graph (ENG-604), which is not on
 * the hosts yet: until the host turns `outlook_mail` on, Outlook mailboxes are
 * listed as "coming soon" instead of failing (spec 2788 MAIL-8).
 */
export function outlookMailEnabled(): boolean {
  const features = typeof window === "undefined" ? undefined : (window.MatrixOS as { features?: { outlook_mail?: boolean } } | undefined)?.features;
  return features?.outlook_mail === true;
}

/** Outlook mailboxes the default loader set aside, by label, for the coming-soon notice. */
let deferredOutlook: string[] = [];

/** The default loader: every connected mailbox with its adapter. */
export const loadConnectedMailAccounts: AccountsLoader = async () => {
  const accounts = await listMailAccounts();
  const outlook = outlookMailEnabled();
  deferredOutlook = outlook ? [] : accounts.filter((account) => account.provider === "outlook").map((account) => account.displayName).slice(0, 10);
  return accounts.filter((account) => outlook || account.provider !== "outlook").map((account) => ({ account, provider: createMailProvider(account) }));
};

export async function resolveAccountsStatus(loader: AccountsLoader): Promise<AccountsStatus> {
  try {
    deferredOutlook = [];
    const entries = await loader();
    const comingSoon = deferredOutlook;
    if (entries.length === 0 && comingSoon.length > 0) return { kind: "outlook_soon", labels: comingSoon };
    return entries.length > 0 ? { kind: "ready", entries, ...(comingSoon.length > 0 ? { comingSoon } : {}) } : { kind: "empty" };
  } catch (error: unknown) {
    const failure = toProviderError(error);
    if (failure.code === "not_supported") return { kind: "unavailable" };
    if (failure.code === "not_connected") return { kind: "empty" };
    console.warn(`[mail] accounts.load.failed (${failure.code})`);
    return { kind: "error" };
  }
}

export function useMailAccounts(loader: AccountsLoader = loadConnectedMailAccounts): { status: AccountsStatus; reload: () => void } {
  const [status, setStatus] = useState<AccountsStatus>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void resolveAccountsStatus(loader).then((next) => {
      if (live) setStatus(next);
    });
    return () => {
      live = false;
    };
  }, [loader, attempt]);
  const reload = useCallback(() => {
    setStatus({ kind: "loading" });
    setAttempt((n) => n + 1);
  }, []);
  return { status, reload };
}
