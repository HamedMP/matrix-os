import type { ProviderAccount, ProviderHarnessKind, ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { createContext, useContext, type ReactNode } from "react";
import { HarnessIcon } from "../agents-providers/AgentRow.js";
import { codingAgentArtworkSrc } from "../coding-agent-artwork.js";
import { Pill } from "../studio/primitives/Pill.js";
import { gatewayChatAvailableMicrousd } from "../agents-providers/utils.js";
import type { AccountObservation } from "./AccountQuotaList.js";

/** Opens a harness's sign-in on this computer; provided by the Agents & providers view. */
export const AccountSignInContext = createContext<((harnessInstanceId: string, kind: ProviderHarnessKind) => void) | undefined>(undefined);

/** The Accounts card's Add account control; provided by the Agents & providers view. */
export const AccountAddContext = createContext<ReactNode>(null);

/** "1h 12m" / "6d 20h" until a reset; null once it has passed. */
export function untilReset(resetsAt: string | null | undefined, now: number): string | null {
  if (!resetsAt) return null;
  const minutes = Math.ceil((Date.parse(resetsAt) - now) / 60_000);
  if (!(minutes > 0)) return null;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  return hours > 0 ? `${hours}h ${rest}m` : `${rest}m`;
}

/** "resets in 1h 12m" from a reset time; null once it has passed. */
export function resetsIn(resetsAt: string | null | undefined, now: number): string | null {
  const left = untilReset(resetsAt, now);
  return left ? `resets in ${left}` : null;
}


function sourceLabel(account: ProviderAccount, harnesses: readonly string[]) {
  const via = harnesses.length ? harnesses.join(", ") : account.providerId;
  const kind = `${via} · ${account.authMethod === "api_key" ? "API key" : "subscription"}`;
  // Signed-out accounts carry a "Sign in again" pill instead.
  return account.authState === "authenticated" ? `${kind} · signed in here` : kind;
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
export function AccountsOverview({ snapshot, observations, now, ranks = {}, actions, rowMenu, footer }: {
  snapshot: ProviderSettingsSnapshot;
  observations?: Readonly<Record<string, AccountObservation>>;
  now: number;
  ranks?: Readonly<Record<string, number>>;
  actions?: ReactNode;
  rowMenu?: (account: ProviderAccount) => ReactNode;
  /** The card's last part (Figma 5.5: 'When a limit is hit mid-task'). */
  footer?: ReactNode;
}) {
  const signIn = useContext(AccountSignInContext);
  const addAccount = useContext(AccountAddContext);
  const harnessesOf = (account: ProviderAccount) => snapshot.harnesses.filter((harness) => harness.accountIds.includes(account.id));
  // The same balance the Chat credit card shows (chat availability within the monthly budget).
  const credit = snapshot.accessSources.find((source) => source.kind === "matrix_gateway" && source.usage.kind === "managed_credit");
  const creditLeft = credit ? gatewayChatAvailableMicrousd(credit, now) : null;
  const money = (micro: number) => new Intl.NumberFormat("en-US", { style: "currency",
    currency: credit?.usage.kind === "managed_credit" ? credit.usage.currency : "USD" }).format(micro / 1_000_000);
  const count = snapshot.accounts.length + (creditLeft !== null ? 1 : 0);
  return (
    <section className="mx-settings-card mx-account-quotas" aria-label="Accounts">
      <header className="mx-settings-card__head">
        <h3 className="mx-settings-card__title">Accounts <small>{count}</small></h3>
        {actions ?? addAccount}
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
            status={!signedIn ? (signIn && harnesses[0]
              ? <button type="button" className="mx-account-quotas__signin" onClick={() => signIn(harnesses[0]!.id, harnesses[0]!.harness)}>Sign in again</button>
              : <Pill tone="needs-you">Sign in again</Pill>)
              : rank ? <Pill tone="neutral">{`Fallback ${rank}`}</Pill> : null}
            menu={rowMenu?.(account)} />
        );
      })}
      {credit && creditLeft !== null && credit.usage.kind === "managed_credit" ? (
        <Row name="Matrix AI credit" mark={<img className="mx-pool__provider-mark" alt="" src={codingAgentArtworkSrc("/matrix-logo.svg")} />}
          source="Any harness · managed"
          usage={<Bar label="Matrix AI credit left"
            percent={credit.usage.limitMicrousd > 0 ? (creditLeft / credit.usage.limitMicrousd) * 100 : 0}
            caption={`${money(creditLeft)} left`} />}
          status={ranks[credit.id] ? <Pill tone="brand">{`Fallback ${ranks[credit.id]}`}</Pill> : null} />
      ) : null}
      {footer}
    </section>
  );
}
