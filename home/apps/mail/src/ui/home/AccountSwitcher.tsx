/**
 * The account switcher in the Mail home header (Figma H.3 `3166:134891`):
 * a pill with the chosen mailbox, and a menu of every mailbox with its
 * unread count, Outlook mailboxes as "Coming soon", and "Add an account",
 * which opens Settings › Integrations. Mail never sees credentials.
 */
import { useRef, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { Popover, initialsFor as initials } from "../../../../_shared/office-ui";
import type { MailAccount } from "../../../../_shared/office-accounts/types/mail";

export interface AccountSwitcherProps {
  accounts: readonly MailAccount[];
  activeId: string;
  /** Inbox unread count per account id. */
  unread: Readonly<Record<string, number>>;
  /** Outlook mailboxes waiting for direct Graph (MAIL-8). */
  comingSoon?: readonly string[];
  onSelect: (accountId: string) => void;
  onAddAccount: () => void;
}

export function AccountSwitcher({ accounts, activeId, unread, comingSoon = [], onSelect, onAddAccount }: AccountSwitcherProps) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const active = accounts.find((account) => account.id === activeId) ?? accounts[0];
  if (!active) return null;
  const close = () => setOpen(false);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="mail-account-pill"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Mailbox: ${active.displayName}`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="mail-account-pill__name">{active.displayName}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      <Popover open={open} onClose={close} anchorRef={anchor} label="Mailboxes" placement="bottom-end" className="mail-account-menu">
        <ul className="mail-account-menu__list">
          {accounts.map((account) => (
            <li key={account.id}>
              <button
                type="button"
                className={`mail-account-menu__item${account.id === active.id ? " is-active" : ""}`}
                aria-current={account.id === active.id ? "true" : undefined}
                onClick={() => {
                  onSelect(account.id);
                  close();
                }}
              >
                <span className="mail-account__avatar" aria-hidden="true">{initials(account.displayName)}</span>
                <span className="mail-account-menu__text">
                  <span className="mail-account-menu__name">{account.displayName}</span>
                  <span className="mail-account-menu__meta">{account.address}</span>
                </span>
                {(unread[account.id] ?? 0) > 0 && <span className="mail-account-menu__count" aria-label={`${unread[account.id]} unread`}>{unread[account.id]}</span>}
              </button>
            </li>
          ))}
          {comingSoon.map((label) => (
            <li key={`soon-${label}`}>
              <div className="mail-account-menu__item is-disabled" aria-disabled="true">
                <span className="mail-account__avatar" aria-hidden="true">{initials(label)}</span>
                <span className="mail-account-menu__text">
                  <span className="mail-account-menu__name">{label}</span>
                  <span className="mail-account-menu__meta">Outlook mail is coming soon</span>
                </span>
              </div>
            </li>
          ))}
          <li>
            <button
              type="button"
              className="mail-account-menu__item"
              onClick={() => {
                close();
                onAddAccount();
              }}
            >
              <span className="mail-account__avatar" aria-hidden="true"><Plus size={12} /></span>
              <span className="mail-account-menu__text">
                <span className="mail-account-menu__name">Add an account</span>
                <span className="mail-account-menu__meta">Settings → Integrations</span>
              </span>
            </button>
          </li>
        </ul>
      </Popover>
    </>
  );
}
