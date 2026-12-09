/**
 * The phone header (Figma M10.4 `3231:9671`): Search and New message on the
 * right, a large "Mail" title, and a one-line subtitle with the mailbox and
 * the agent drafts waiting for review. Shown only at phone width (CSS); the
 * host's Back and tab bar stay the host's (WS-17).
 */
import { PenLine, Search } from "lucide-react";

export interface MobileHeaderProps {
  /** The first mailbox address; its local part leads the subtitle. */
  address: string | undefined;
  /** Agent drafts waiting for the owner's review. */
  waiting: number;
  searching: boolean;
  onSearch: () => void;
  onCompose: () => void;
}

export function mobileSubtitle(address: string | undefined, waiting: number): string {
  const local = address ? `${address.slice(0, Math.max(0, address.indexOf("@")))}@` : "";
  const drafts = waiting === 0 ? "" : `${waiting} ${waiting === 1 ? "draft" : "drafts"} waiting for you`;
  return [local, drafts].filter(Boolean).join(" · ");
}

export function MobileHeader({ address, waiting, searching, onSearch, onCompose }: MobileHeaderProps) {
  const subtitle = mobileSubtitle(address, waiting);
  return (
    <header className="mail-mobile-header">
      <div className="mail-mobile-header__actions">
        <button type="button" className="mail-mobile-header__action" aria-label="Search mail" aria-pressed={searching} onClick={onSearch}>
          <Search size={22} aria-hidden="true" />
        </button>
        <button type="button" className="mail-mobile-header__action" aria-label="New message" onClick={onCompose}>
          <PenLine size={22} aria-hidden="true" />
        </button>
      </div>
      <h2 className="mail-mobile-header__title">Mail</h2>
      {subtitle && <p className="mail-mobile-header__subtitle">{subtitle}</p>}
    </header>
  );
}
