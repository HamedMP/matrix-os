import { useState, type ReactNode } from "react";
import { SettingsCard, SettingsRow } from "../SettingsRow.js";
import { SignOutDialog } from "./SignOutDialog.js";

export interface AccountIdentity {
  name: string;
  email?: string | null;
  avatarUrl?: string | null;
  /** "Google", "GitHub", "Email code"; omitted when unknown. */
  signInMethod?: string | null;
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "M";
}

/**
 * Settings · Account (spec 2792 LC-21, Figma 3g.15 3050:14426): identity and
 * sign-in method, a slot for WS-16's ReferralRow, sign out of this device, and
 * Delete account as a quiet secondary action.
 */
export function AccountPage({ identity, deviceLabel, onManageAccount, loadReadiness, onSignOut, onDeleteAccount, referral }: {
  identity: AccountIdentity;
  deviceLabel: string;
  onManageAccount?: () => void;
  loadReadiness(signal: AbortSignal): Promise<unknown>;
  onSignOut(): Promise<void>;
  onDeleteAccount?: () => void;
  /** WS-16 `ReferralRow`; renders nothing until registered. */
  referral?: ReactNode;
}) {
  const [signingOut, setSigningOut] = useState(false);
  const detail = [identity.email, identity.signInMethod ? `signed in with ${identity.signInMethod}` : null].filter(Boolean).join(" · ");
  return (
    <div className="mx-account">
      <section className="mx-settings-card mx-account__identity">
        <span className="mx-account__avatar" aria-hidden="true">
          {identity.avatarUrl ? <img src={identity.avatarUrl} alt="" referrerPolicy="no-referrer" /> : initials(identity.name)}
        </span>
        <div className="mx-account__who">
          <p className="mx-account__name">{identity.name}</p>
          {detail ? <p className="mx-settings-row__description">{detail}</p> : null}
        </div>
        {onManageAccount ? <button type="button" className="mx-button" onClick={onManageAccount}>Manage account</button> : null}
      </section>
      {referral ?? null}
      <SettingsCard title="Danger zone">
        <SettingsRow
          label="Sign out"
          description="Agents keep running on your computers."
          control={<button type="button" className="mx-button" onClick={() => setSigningOut(true)}>Sign out</button>}
        />
        {onDeleteAccount ? (
          <SettingsRow
            label="Delete account"
            description="Shuts down your Matrix computer and removes your data."
            control={<button type="button" className="mx-button mx-button--quiet" onClick={onDeleteAccount}>Delete…</button>}
          />
        ) : null}
      </SettingsCard>
      {signingOut ? (
        <SignOutDialog deviceLabel={deviceLabel} loadReadiness={loadReadiness} onSignOut={onSignOut} onClose={() => setSigningOut(false)} />
      ) : null}
    </div>
  );
}
