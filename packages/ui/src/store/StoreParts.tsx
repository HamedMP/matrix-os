import { useState } from "react";
import { Check } from "lucide-react";
import type { StoreCreator, StoreIncompatibility, StoreInstallSource, StoreIntegrationState, StoreListingView, StoreWorksWith } from "@matrix-os/contracts/store";
import { storeCategoryLabel } from "@matrix-os/contracts/store";
import { formatInstalls } from "./store-format.js";
import { Button, type ButtonProps } from "../Button.js";
import { RabbitGlyph } from "../matrix-agent/RabbitGlyph.js";
import { McpServiceLogo } from "../integrations/McpServiceLogo.js";

/** Figma 03 Button (`3030:65`): 24 px small, 28 px medium. Outside Studio, store.css maps the Studio tokens to the shell's. */
export function StoreButton(props: Omit<ButtonProps, "tone">) {
  return <Button tone="studio" {...props} />;
}

type ChipState = StoreIntegrationState | "not_granted";

const CHIP_COPY: Record<Exclude<ChipState, "unknown">, string> = {
  connected: "Connected",
  needs_connecting: "Needs connecting",
  optional: "Optional",
  failed: "Didn’t connect",
  not_granted: "Access not granted",
};

/** R-UI-2/R-UI-3: a state is never colour alone; the text label and accessible name carry it.
 * Store/Integration chip (`3188:146366`): logo, name, then a check or dot with the state. */
export function StoreIntegrationChip({ service, state }: { service: Pick<StoreWorksWith, "name"> & { id?: string }; state: ChipState }) {
  return (
    <span className="mxst-chip" data-state={state} aria-label={state === "unknown" ? service.name : `${service.name}, ${CHIP_COPY[state].toLowerCase()}`}>
      <McpServiceLogo presetId={service.id} name={service.name} size={16} bare />
      <span className="mxst-chip__name">{service.name}</span>
      {/* Copy pass: an unknown state (inventory not readable) shows the name only, not a failed-probe label. */}
      {state === "unknown" ? null : (
        <span className="mxst-chip__state" aria-hidden="true">
          {state === "connected" ? <Check size={12} strokeWidth={2} /> : state === "needs_connecting" || state === "failed" ? <span className="mxst-chip__dot" /> : null}
          {CHIP_COPY[state]}
        </span>
      )}
    </span>
  );
}

function initials(name: string): string {
  return name.split(/\s+/).map(part => part.charAt(0)).join("").slice(0, 2).toUpperCase();
}

/** Store/Creator avatar (`3188:146384`), Matrix variant: the rabbit on the primary action fill. */
export function StoreMatrixAvatar() {
  return <span className="mxst-creator__avatar" data-kind="matrix" aria-hidden="true"><RabbitGlyph size={11} /></span>;
}

export function StoreCreatorAvatar({ creator }: { creator: StoreCreator }) {
  return (
    <span className="mxst-creator">
      {creator.kind === "matrix" ? <StoreMatrixAvatar /> : <span className="mxst-creator__avatar" data-kind={creator.kind} aria-hidden="true">{initials(creator.name)}</span>}
      <span className="mxst-creator__name">{creator.name}</span>
    </span>
  );
}

export function StoreAppIcon({ src, name, size }: { src: string; name: string; size: number }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return (
    <span className="mxst-icon" style={{ width: size, height: size }} aria-hidden="true">
      {failedSrc === src || !src ? <span className="mxst-icon__letter">{name.charAt(0)}</span> : <img src={src} alt="" width={size} height={size} onError={() => setFailedSrc(src)} />}
    </span>
  );
}

/** Rating and installs, shown only when they exist: no "★ 0" over zero ratings. */
export function StoreMeta({ listing, withCategory }: { listing: StoreListingView; withCategory?: boolean }) {
  const parts: string[] = [];
  if (withCategory) parts.push(storeCategoryLabel(listing.category));
  if (listing.rating.count > 0) parts.push(`★ ${listing.rating.average.toFixed(1)}`);
  if (listing.installCount > 0) parts.push(formatInstalls(listing.installCount));
  if (parts.length === 0) return null;
  return <span className="mxst-meta">{parts.join(" · ")}</span>;
}

export interface StoreActionProps {
  listing: StoreListingView;
  /** `source`: where Get was pressed, when the page alone does not say (Made for you on Discover). */
  onGet(listing: StoreListingView, source?: StoreInstallSource): void;
  onOpen(listing: StoreListingView): void;
  /** The host's system update for this computer (`StorePort.updateSystem`), when it has one. */
  onUpdateSystem?(): void;
}

/**
 * R-ER-4: what a release needs when this computer's Matrix is too old for it. Shown in place of
 * Get (listing detail) and Update (My apps), with the same words as the install dialog. Where the
 * host can open this computer's system update, the action is offered; elsewhere the words say
 * where to find it.
 */
export function StoreNeedsMatrix({ incompatible, onUpdateSystem }: { incompatible: StoreIncompatibility; onUpdateSystem?(): void }) {
  const needs = `Needs Matrix ${incompatible.minVersion} or newer · this computer runs ${incompatible.currentVersion}.`;
  if (!onUpdateSystem) return <span className="mxst-muted" role="status">{needs} Update it from Settings → System.</span>;
  return (
    <>
      <span className="mxst-muted" role="status">{needs}</span>
      <StoreButton variant="secondary" size="sm" onClick={onUpdateSystem}>Open system update</StoreButton>
    </>
  );
}

/** Get becomes Open once installed (R-BR-4). An app this computer cannot run yet has no Get. */
export function StoreGetButton({ listing, onGet, onOpen, onUpdateSystem }: StoreActionProps) {
  return listing.installed ? (
    <StoreButton variant="secondary" size="sm" aria-label={`Open ${listing.name}`} onClick={() => onOpen(listing)}>Open</StoreButton>
  ) : listing.incompatible ? (
    <StoreNeedsMatrix incompatible={listing.incompatible} onUpdateSystem={onUpdateSystem} />
  ) : (
    <StoreButton variant="secondary" size="sm" aria-label={`Get ${listing.name}`} onClick={() => onGet(listing)}>Get</StoreButton>
  );
}

export function StoreAppTile({ listing, iconUrl, onSelect, ...actions }: StoreActionProps & { iconUrl: string; onSelect(listing: StoreListingView): void }) {
  return (
    <article className="mxst-tile" data-accent={listing.accent}>
      <button type="button" className="mxst-tile__art" aria-label={`${listing.name} details`} onClick={() => onSelect(listing)}>
        <StoreAppIcon src={iconUrl} name={listing.name} size={72} />
      </button>
      <div className="mxst-tile__head">
        <h3 className="mxst-tile__name">{listing.name}</h3>
        <StoreGetButton listing={listing} {...actions} />
      </div>
      <p className="mxst-tile__tagline">{listing.description}</p>
      <div className="mxst-tile__foot">
        <StoreCreatorAvatar creator={listing.creator} />
        <StoreMeta listing={listing} />
      </div>
    </article>
  );
}

/** "Show more" for a paged list: follows the next cursor, and says so when a page fails. */
export function StoreShowMore({ more, label = "Show more" }: { more: { hasMore: boolean; loading: boolean; error: string | null; loadMore(): void }; label?: string }) {
  if (!more.hasMore) return null;
  return (
    <div className="mxst-show-more">
      {more.error ? <span role="alert" className="mxst-inline-error">Couldn't load more. </span> : null}
      <StoreButton variant="ghost" size="sm" disabled={more.loading} aria-busy={more.loading || undefined} onClick={more.loadMore}>{more.loading ? "Loading…" : more.error ? "Try again" : label}</StoreButton>
    </div>
  );
}

export function StoreAppRow({ listing, iconUrl, onSelect, ...actions }: StoreActionProps & { iconUrl: string; onSelect(listing: StoreListingView): void }) {
  return (
    <li className="mxst-row">
      <button type="button" className="mxst-row__main" aria-label={`${listing.name} details`} onClick={() => onSelect(listing)}>
        <StoreAppIcon src={iconUrl} name={listing.name} size={48} />
        <span className="mxst-row__text">
          <strong>{listing.name}</strong>
          <span className="mxst-row__tagline">{listing.tagline}</span>
          <StoreMeta listing={listing} withCategory />
        </span>
      </button>
      <StoreGetButton listing={listing} {...actions} />
    </li>
  );
}
