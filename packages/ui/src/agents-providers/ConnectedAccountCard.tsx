import type { ReactNode } from "react";
import { isKeylessNativeHarnessRoute, type ProviderAccount, type ProviderAccessSource, type ProviderHarnessInstance } from "@matrix-os/contracts";
import { isUndiscoveredFreeOpenCode } from "./studio-route-presentation.js";
import { AllowanceMeter } from "./AllowanceMeter.js";
import { connectedAccountLabel, providerName, shortDate, usageLines } from "./utils.js";

/** Connected presentation consumes observed identity and usage, never inferred plan limits. */
export function ConnectedAccountCard({ harness, account, source, action, disabled, onRefresh, saved = false, savedReason = "sign_in", showRefresh = true }: {
  harness: ProviderHarnessInstance;
  account?: ProviderAccount;
  source?: ProviderAccessSource;
  action?: ReactNode;
  saved?: boolean;
  savedReason?: "sign_in" | "off" | "existing_codex";
  /** Off when the owning panel already offers its own "Check again" action. */
  showRefresh?: boolean;
  disabled: boolean;
  onRefresh: () => void;
}) {
  // A free OpenCode route has no account, usage or sign-in to show or re-check.
  if (!account && (source ? isKeylessNativeHarnessRoute(harness, source) : isUndiscoveredFreeOpenCode(harness, source))) {
    return <section className="matrix-ap-connected" aria-label={`${harness.displayName} connection`}>
      <h3>Connection</h3>
      <div className="matrix-ap-account">
        <div className="matrix-ap-account-main"><div><strong>Free models · no sign-in needed</strong></div></div>
        <div className="matrix-ap-account-actions">{action}</div>
      </div>
    </section>;
  }
  // A provider never shares an API key's usage with Matrix; name who bills it instead.
  const { apiKey, label } = connectedAccountLabel(harness.harness, account, source);
  const usage = source && !apiKey ? usageLines(source.usage) : null;
  return <section className="matrix-ap-connected" aria-label={`${harness.displayName} ${saved ? "saved account" : "connection"}`}>
    <h3>{saved ? "Saved account" : "Connection"}</h3>
    <div className="matrix-ap-account">
      <div className="matrix-ap-account-main"><div>
        <strong>{account?.connectionDetails?.planName ?? label}</strong>
        <span>{apiKey ? `Billed per request by ${providerName(account?.providerId ?? source?.providerId) ?? "your provider"}`
          : account?.connectionDetails?.email ?? account?.displayName ?? source?.displayName ?? "Account information unavailable"}</span>
      </div></div>
      {apiKey ? null : <div className="matrix-ap-account-usage">
        <strong>{usage?.primary ?? "Usage unavailable"}</strong>
        {source?.usage.kind === "subscription_allowance" ? <>
          <AllowanceMeter label={account?.displayName ?? harness.displayName} usage={source.usage} />
          <span>{usage?.secondary}</span>
        </> : null}
        {usage?.stale ? <span>Usage last confirmed {shortDate(source?.usage.asOf ?? null)}</span> : null}
      </div>}
      <div className="matrix-ap-account-actions">{action}</div>
    </div>
    {saved ? <p className="matrix-ap-help">{savedReason === "existing_codex" ? "Connect the Codex account already signed in on this computer."
      : savedReason === "off" ? "Codex is off on this Computer. Reconnect to turn it back on."
      : "Sign in again so Chat can use this account."}</p> : null}
    {showRefresh && (!action || !usage || source?.usage.kind === "unavailable") ? <button type="button" className="matrix-ap-link-button" disabled={disabled} onClick={onRefresh}>Check account again</button> : null}
  </section>;
}
