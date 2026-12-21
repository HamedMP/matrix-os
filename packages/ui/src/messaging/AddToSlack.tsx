import type { CSSProperties } from 'react';
import { isPrivatePreviewHandle, messagingPlatformUrl } from '@matrix-os/contracts';
import { Button } from '../Button.js';

// Match the adjacent WhatsApp connection link. The separate installer has
// its own primary action and no Slack mark in a surrounding card heading.
const linkStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 44,
  padding: '10px 14px',
  border: '1px solid var(--matrix-border, var(--border))',
  borderRadius: 10,
  fontSize: 14,
  fontWeight: 500,
  textDecoration: 'none',
  color: 'inherit',
  maxWidth: '100%',
  cursor: 'pointer',
};
const buttonStyle: CSSProperties = {
  ...linkStyle,
  gap: 10,
  padding: '10px 18px',
  border: '1px solid var(--matrix-border, var(--border-subtle, var(--border)))',
  borderRadius: 'var(--matrix-radius-md, 10px)',
  color: 'var(--matrix-fg, var(--text-primary, var(--foreground)))',
  fontWeight: 600,
  background: undefined,
  outline: undefined,
};

export function SlackMark() {
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
    <rect x="10" y="1" width="4" height="9" rx="2"/><rect x="15" y="10" width="9" height="4" rx="2"/>
    <rect x="10" y="15" width="4" height="9" rx="2"/><rect x="1" y="10" width="9" height="4" rx="2"/>
    <rect x="5" y="5" width="4" height="4" rx="2"/><rect x="15" y="5" width="4" height="4" rx="2"/>
    <rect x="15" y="15" width="4" height="4" rx="2"/><rect x="5" y="15" width="4" height="4" rx="2"/>
  </svg>;
}
export function browserPreviewCandidate(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  return /^\/vm\/(pv-[^/]*)(?:\/|$)/.exec(window.location.pathname)?.[1];
}

// The installed Preview shell may have a newer installer page than the hosted
// shell. Carry only the verified handle into the page URL, never OAuth data.
function previewInstallUrl(hostedUrl: string | null, handle: string | undefined, source: 'browser' | 'desktop'): string | null {
  if (!hostedUrl || !handle) return hostedUrl;
  const url = new URL(hostedUrl);
  if (!isPrivatePreviewHandle(handle) || (source === 'browser' && window.location.origin !== url.origin)) return null;
  url.pathname = `/vm/${handle}${url.pathname}`;
  return url.href;
}

/** Every install entry goes through Matrix; never a stateless Slack share URL. */
export function AddToSlack({
  onClick, onOpen, busy = false, disabled = false, platformOrigin, desktopPreviewHandle, allowDevelopmentOrigin = false,
}: {
  onClick?: () => void;
  onOpen?: (url: string) => void;
  busy?: boolean;
  disabled?: boolean;
  platformOrigin?: string | null;
  desktopPreviewHandle?: string;
  allowDevelopmentOrigin?: boolean;
}) {
  const hostedUrl=messagingPlatformUrl('/slack/install',platformOrigin,allowDevelopmentOrigin);
  // Electron takes the selected handle from its authenticated connection, never its file URL.
  const url = onClick ? hostedUrl : onOpen
    ? previewInstallUrl(hostedUrl, desktopPreviewHandle, 'desktop')
    : previewInstallUrl(hostedUrl, browserPreviewCandidate(), 'browser');
  if (!url) {
    return <Button className="matrix-add-to-slack" variant="secondary" disabled
      style={{ ...buttonStyle, cursor: 'not-allowed' }}>Add to Slack</Button>;
  }
  if (onClick || disabled || busy) {
    const inactive = disabled || busy;
    return <Button className="matrix-add-to-slack" variant="secondary" onClick={onClick}
      disabled={inactive} aria-busy={busy}
      style={inactive ? { ...buttonStyle, opacity: 0.6, cursor: 'not-allowed' } : buttonStyle}>
      <SlackMark />{busy ? 'Opening Slack…' : 'Add to Slack'}
    </Button>;
  }
  return <a className="matrix-add-to-slack" href={url} onClick={onOpen ? event=>{event.preventDefault();onOpen(url);} : undefined} target="_blank" rel="noopener noreferrer" style={linkStyle}>Add to Slack</a>;
}
