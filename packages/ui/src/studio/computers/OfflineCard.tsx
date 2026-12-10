import { CloudOff, LoaderCircle } from "lucide-react";
import { Button } from "../../Button.js";

export interface OfflineCardProps {
  computer: string;
  retry?: { attempt: number; of: number } | null;
  stopped?: boolean;
  lastSeen?: string;
  onReconnect: () => void;
  onOpenLocal?: () => void;
}

/**
 * Figma 3f.4 Computer offline `3046:9966` (R19): over that computer's panes only; the last output stays
 * visible underneath and other computers keep working.
 */
export function OfflineCard({ computer, retry, stopped, lastSeen, onReconnect, onOpenLocal }: OfflineCardProps) {
  return (
    <div className="st-offline-overlay" role="alert">
      <div className="st-offline-card">
        <span className="st-empty-glyph" aria-hidden><CloudOff strokeWidth={1.75} /></span>
        <div>
          <h2 className="st-empty-title">{computer} is offline</h2>
          <p className="st-empty-desc">
            {stopped || !retry ? "Matrix stopped retrying." : `Retrying in the background (${retry.attempt} of ${retry.of}).`}
            {lastSeen ? ` Last seen ${lastSeen}.` : ""} What ran there keeps running and comes back when it reconnects.
          </p>
        </div>
        <div className="st-empty-actions">
          <Button tone="studio" variant="primary" size="sm" onClick={onReconnect}>Reconnect</Button>
          {onOpenLocal ? <Button tone="studio" variant="outline" size="sm" onClick={onOpenLocal}>Open on This computer</Button> : null}
        </div>
      </div>
    </div>
  );
}

/** Figma 3f.3 Reconnecting `3046:9545`: one banner, tabs kept, no overlay spinner (R19). */
export function ReconnectBanner({ computer }: { computer: string }) {
  return (
    <div className="st-reconnect-banner" role="status">
      <LoaderCircle aria-hidden className="st-spin" strokeWidth={1.75} />
      <span>{`Reconnecting to ${computer}… Your tabs stay open.`}</span>
    </div>
  );
}
