import type { ReactNode } from "react";
import { Clock, File, Folder, Laptop, MessageSquare, RefreshCw, SquareTerminal } from "lucide-react";
import { Button } from "../../Button.js";
import { EmptyState } from "./EmptyState.js";
import type { StudioSharedOfflinePresentation, StudioSharedRole } from "./shared-access.js";
import "./studio-shared-offline.css";

const itemDetails = {
  chat: { icon: MessageSquare, label: "Chat" },
  file: { icon: File, label: "File" },
  folder: { icon: Folder, label: "Folder" },
  project: { icon: Folder, label: "Project" },
  terminal: { icon: SquareTerminal, label: "Terminal" },
} as const;
const roleLabel = { viewer: "Viewer", editor: "Editor", owner: "Owner" } as const;

interface StudioSharedOfflineProps extends StudioSharedOfflinePresentation {
  lastSeen?: string | null;
  role?: StudioSharedRole | undefined;
  onRetry?: () => void;
  close?: ReactNode;
}

function formatLastSeen(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  return new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function computerLabel(ownerName?: string, computerName?: string): string {
  if (ownerName && computerName) return `${ownerName} · ${computerName}`;
  if (computerName) return computerName;
  return ownerName ? `${ownerName}’s computer` : "The owner's computer";
}

/** Use safe presentation fields from the current authorized directory only. Resource output belongs to the live view. */
export function StudioSharedOffline({ lastSeen, role, ownerName, computerName, items = [], onRetry, onMessageOwner, close }: StudioSharedOfflineProps) {
  const when = formatLastSeen(lastSeen);
  const title = `${computerLabel(ownerName, computerName)} is offline`;
  return <div className="st-shared ph-no-capture st-shared-offline" data-availability="offline">
    <EmptyState icon={Laptop} title={title}
      description="Going offline doesn’t remove shared items or change your role.">
      <div className="st-shared-offline-meta">
        {when ? <span><Clock aria-hidden size={13} />Last seen {when}</span> : null}
        {role ? <span>Your last verified role was {roleLabel[role]}.</span> : null}
      </div>
      <div className="st-empty-actions" data-studio-nav="">
        {onRetry ? <Button tone="studio" size="sm" onClick={onRetry}><RefreshCw aria-hidden size={13} />Try now</Button> : null}
        {ownerName && onMessageOwner ? <Button tone="studio" variant="outline" size="sm" onClick={onMessageOwner}>Message {ownerName}</Button> : null}
        {close}
      </div>
      {items.length > 0 ? <OfflineShares items={items} /> : null}
    </EmptyState>
  </div>;
}

function OfflineShares({ items }: { items: NonNullable<StudioSharedOfflineProps["items"]> }) {
  return <section aria-label="Still shared with you" className="st-shared-offline-list">
    <header><h3>Still shared with you</h3><span>Opens when the computer is back</span></header>
    <ul>
      {items.map((item) => {
        const { icon: Icon, label } = itemDetails[item.kind];
        return <li key={item.scopeId}>
          <span><Icon aria-hidden size={14} />{item.title}<small>{label}</small></span><span>{roleLabel[item.role]}</span>
        </li>;
      })}
    </ul>
  </section>;
}
