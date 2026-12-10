import type { ReactNode } from "react";
import { Database, HardDrive, Monitor, Plug, Users } from "lucide-react";
import { deriveStoreIntegrationStates, storeCategoryLabel, type StoreCreator, type StoreListingView } from "@matrix-os/contracts/store";
import { StoreAppIcon, StoreCreatorAvatar, StoreGetButton, StoreIntegrationChip, type StoreActionProps } from "./StoreParts.js";
import { McpServiceLogo } from "../integrations/McpServiceLogo.js";
import { formatInstalls } from "./store-format.js";
import { humanizeAction, restoreAccessCopy } from "./install-model.js";
import type { StoreInventory } from "./use-store-data.js";

export interface StoreListingDetailProps extends Omit<StoreActionProps, "listing"> {
  listing: StoreListingView;
  inventory: StoreInventory | undefined;
  iconUrl(listing: StoreListingView): string;
  /** The Share control (copies the Store-issued link), or null when the Store gave no link. */
  share: ReactNode;
  /** Ratings and reviews (R-DT-4/R-DT-5). */
  reviews: ReactNode;
}

function creatorLine(creator: StoreCreator): string {
  const kind = creator.kind === "matrix" ? "Made by Matrix" : creator.kind === "org" ? "Organization" : "Independent creator";
  return creator.appCount !== undefined && creator.kind !== "matrix" ? `${kind} · ${creator.appCount} app${creator.appCount === 1 ? "" : "s"}` : kind;
}

function actionsLine(actions: readonly string[]): string {
  return actions.map(humanizeAction).join(" · ");
}

/**
 * App detail (Figma 79.4): header with the creator and a meta line, then a main column (About,
 * Works with as one row per integration, Reviews) beside an "About this app" column (Where it runs,
 * Permissions, Version history). Sections the Store has no data for yet (screenshots, the creator's
 * other apps, earlier versions) are left out rather than faked.
 */
export function StoreListingDetail({ listing, inventory, iconUrl, share, reviews, onGet, onOpen, onUpdateSystem }: StoreListingDetailProps) {
  const states = deriveStoreIntegrationStates(listing.worksWith, inventory ?? null);
  const connected = states.filter(s => s.state === "connected").length;
  return (
    <article className="mxst-detail" aria-labelledby="mxst-detail-title">
      <header className="mxst-detail__head">
        <span className="mxst-detail__art" data-accent={listing.accent}><StoreAppIcon src={iconUrl(listing)} name={listing.name} size={88} /></span>
        <div className="mxst-detail__title">
          <h2 id="mxst-detail-title">{listing.name}</h2>
          <p className="mxst-detail__tagline">{listing.tagline}</p>
          <p className="mxst-detail__by"><StoreCreatorAvatar creator={listing.creator} /><span className="mxst-detail__by-line">{creatorLine(listing.creator)}</span></p>
          <p className="mxst-detail__meta" data-testid="mxst-detail-meta">
            {listing.rating.count > 0 ? <span>★ {listing.rating.average.toFixed(1)} · {listing.rating.count} rating{listing.rating.count === 1 ? "" : "s"}</span> : <span>No ratings yet</span>}
            {listing.installCount > 0 ? <span>{formatInstalls(listing.installCount)} installs</span> : null}
            <span>Version {listing.version}</span>
            <span>{storeCategoryLabel(listing.category)}</span>
          </p>
        </div>
        <div className="mxst-detail__actions">
          {share}
          <StoreGetButton listing={listing} onGet={onGet} onOpen={onOpen} onUpdateSystem={onUpdateSystem} />
        </div>
      </header>

      <div className="mxst-detail__body">
        <div className="mxst-detail__main">
          <section aria-labelledby="mxst-about">
            <h3 id="mxst-about" className="mxst-section-title">About</h3>
            <p>{listing.description}</p>
            {listing.highlights.length > 0 ? <ul className="mxst-highlights">{listing.highlights.map(h => <li key={h}>{h}</li>)}</ul> : null}
          </section>

          {listing.worksWith.length > 0 ? (
            <section aria-labelledby="mxst-works-with">
              {/* R-DT-3: "N of M connected" only when M > 0 and the inventory is known. */}
              <h3 id="mxst-works-with" className="mxst-section-title">
                Works with{inventory ? <>{" "}<span className="mxst-muted mxst-section-title__count">{connected} of {listing.worksWith.length} connected</span></> : null}
              </h3>
              <ul className="mxst-integrations" aria-label="Integrations">
                {listing.worksWith.map((service, index) => (
                  <li key={service.id} className="mxst-integration">
                    <McpServiceLogo presetId={service.id} name={service.name} size={24} bare />
                    <span className="mxst-integration__text">
                      <strong>{service.name}</strong>
                      <span className="mxst-muted">{actionsLine(service.actions)}{service.optional ? " · Optional" : ""}</span>
                    </span>
                    <StoreIntegrationChip service={service} state={states[index]?.state ?? "unknown"} />
                  </li>
                ))}
              </ul>
              {/* Codex r4 P1-2: connecting later doesn't widen an installed app's grant (re-consent is unbuilt). */}
              <p className="mxst-muted">Missing one? You can still install it with limited access. {restoreAccessCopy(["it"])}</p>
            </section>
          ) : null}

          {reviews}
        </div>

        <aside className="mxst-detail__aside" aria-label="About this app">
          <section className="mxst-card" aria-labelledby="mxst-where">
            <h3 id="mxst-where" className="mxst-section-title">Where it runs</h3>
            <ul className="mxst-facts">
              <li><Monitor size={14} aria-hidden="true" />On your Matrix computer, in the sandboxed app runtime</li>
              <li><HardDrive size={14} aria-hidden="true" />Its data lives in your Matrix database, not the creator’s</li>
              <li><Users size={14} aria-hidden="true" />You can share it with your organization after install</li>
            </ul>
          </section>
          <section className="mxst-card" aria-labelledby="mxst-permissions">
            <h3 id="mxst-permissions" className="mxst-section-title">Permissions</h3>
            <ul className="mxst-permissions">
              {listing.worksWith.map(service => (
                <li key={service.id} className="mxst-permission-row">
                  <span className="mxst-permission-row__tile" aria-hidden="true"><Plug size={16} /></span>
                  <span className="mxst-permission-row__text"><strong>{service.name}{service.optional ? " (optional)" : ""}</strong><span className="mxst-muted">{actionsLine(service.actions)}</span></span>
                </li>
              ))}
              <li className="mxst-permission-row">
                <span className="mxst-permission-row__tile" aria-hidden="true"><Database size={16} /></span>
                <span className="mxst-permission-row__text"><strong>Its own database tables</strong><span className="mxst-muted">In your Matrix database</span></span>
              </li>
            </ul>
          </section>
          <section className="mxst-card" aria-labelledby="mxst-versions">
            <div className="mxst-card__head">
              <h3 id="mxst-versions" className="mxst-section-title">Version history</h3>
              <span className="mxst-pill" data-tone="done">Current</span>
            </div>
            <p className="mxst-version">
              <span className="mxst-version__number">{listing.version}</span>
              {/* When the live release came out (not the listing's first publication). No date when unknown. */}
              {listing.releasedAt ? <span className="mxst-muted">Released {new Date(listing.releasedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span> : null}
            </p>
          </section>
        </aside>
      </div>
    </article>
  );
}
