import type { ProviderAccount, ProviderHarnessKind, ProviderSettingsSnapshot } from "@matrix-os/contracts";
import type { ReactNode } from "react";
import { HarnessIcon } from "../agents-providers/AgentRow.js";
import { codingAgentArtworkSrc } from "../coding-agent-artwork.js";
import { Pill } from "../studio/primitives/Pill.js";
import type { AccountObservation } from "./AccountQuotaList.js";

/** "resets in 1h 12m" from a reset time; null once it has passed. */
export function resetsIn(resetsAt: string | null | undefined, now: number): string | null {
  if (!resetsAt) return null;
  const minutes = Math.ceil((Date.parse(resetsAt) - now) / 60_000);
  if (!(minutes > 0)) return null;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return `resets in ${days}d ${hours}h`;
  return hours > 0 ? `resets in ${hours}h ${rest}m` : `resets in ${rest}m`;
}

const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(2)}`;

function sourceLabel(account: ProviderAccount, harnesses: readonly string[]) {
  const via = harnesses.length ? harnesses.join(", ") : account.providerId;
  const here = account.authState === "authenticated" ? "signed in here" : "not signed in here";
  return `${via} · ${account.authMethod === "api_key" ? "API key" : "subscription"} · ${here}`;
}

function Row({ name, mark, source, usage, status, menu }: {
  name: string; mark: ReactNode; source: string; usage: ReactNode; status: ReactNode; menu?: ReactNode;
}) {
  return (
    <div role="group" aria-label={name} className="mx-account-quotas__row">
      <div className="mx-account-quotas__name">
        <span className="mx-pool__mark">{mark}</span>
        <div><strong>{name}</strong><small>{source}</small></div>
      </div>
      <div className="mx-account-quotas__windows">{usage}</div>
      <div className="mx-account-quotas__actions">{status}{menu}</div>
    </div>
  );
}

function Bar({ label, percent, caption, warn }: { label: string; percent: number; caption: string; warn?: boolean }) {
  return (
    <div>
      <div className="mx-budgets__bar" role="progressbar" aria-label={label} aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} data-level={warn ? "warn" : "ok"} />
      </div>
      <small title={caption}>{caption}</small>
    </div>
  );
}

/**
 * Every account signed in on this computer, across harnesses, with its usage windows, reset times and sign-in
 * state, plus Matrix AI credit (Figma 5.5 `3063:19360`; Hamed 2026-12-09). Read-only: the fallback order and
 * auto-switch live in the pool card below. `ranks` marks accounts in that order.
 */
export function AccountsOverview({ snapshot, observations, now, ranks = {}, actions, rowMenu }: {
  snapshot: ProviderSettingsSnapshot;
  observations?: Readonly<Record<string, AccountObservation>>;
  now: number;
  ranks?: Readonly<Record<string, number>>;
  actions?: ReactNode;
  rowMenu?: (account: ProviderAccount) => ReactNode;
}) {
  const harnessesOf = (account: ProviderAccount) => snapshot.harnesses.filter((harness) => harness.accountIds.includes(account.id));
  const credit = snapshot.accessSources.find((source) => source.kind === "matrix_gateway"
    && source.usage.kind === "managed_credit" && source.usage.state === "current" && source.usage.currency === "USD");
  const count = snapshot.accounts.length + (credit ? 1 : 0);
  return (
    <section className="mx-settings-card mx-account-quotas" aria-label="Accounts">
      <header className="mx-settings-card__head">
        <h3 className="mx-settings-card__title">Accounts <small>{count}</small></h3>
        {actions}
      </header>
      {count === 0 ? <p className="mx-account-quotas__empty">No accounts on this computer yet. Add a subscription or API key.</p> : null}
      {snapshot.accounts.map((account) => {
        const harnesses = harnessesOf(account);
        const kind: ProviderHarnessKind | undefined = harnesses[0]?.harness;
        const signedIn = account.authState === "authenticated";
        const reading = signedIn ? observations?.[account.id] : undefined;
        const rank = ranks[account.id];
        return (
          <Row key={account.id} name={account.displayName}
            mark={kind ? <HarnessIcon harness={kind} /> : null}
            source={sourceLabel(account, harnesses.map((harness) => harness.displayName))}
            usage={reading?.windows.length ? reading.windows.map((window) => {
              const reset = resetsIn(window.resetsAt, now);
              return <Bar key={window.label} label={`${account.displayName} ${window.label}`} percent={window.percent}
                warn={window.percent >= 80} caption={`${window.label} ${Math.round(window.percent)}%${reset ? ` · ${reset}` : ""}`} />;
            }) : <small>{signedIn ? "No usage reading yet" : ""}</small>}
            status={!signedIn ? <Pill tone="needs-you">Sign in again</Pill> : rank ? <Pill tone="neutral">{`Fallback ${rank}`}</Pill> : null}
            menu={rowMenu?.(account)} />
        );
      })}
      {credit && credit.usage.kind === "managed_credit" ? (
        <Row name="Matrix AI credit" mark={<img className="mx-pool__provider-mark" alt="" src={codingAgentArtworkSrc("/matrix-logo.svg")} />}
          source="Any harness · managed"
          usage={credit.usage.limitMicrousd > 0 ? <Bar label="Matrix AI credit left"
            percent={(credit.usage.remainingMicrousd / credit.usage.limitMicrousd) * 100}
            caption={`${usd(credit.usage.remainingMicrousd)} of ${usd(credit.usage.limitMicrousd)} left`} /> : null}
          status={ranks[credit.id] ? <Pill tone="brand">{`Fallback ${ranks[credit.id]}`}</Pill> : null} />
      ) : null}
    </section>
  );
}
