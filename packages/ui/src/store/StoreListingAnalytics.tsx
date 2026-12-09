import { Check, RefreshCw } from "lucide-react";
import type { StoreListingAnalytics, StorePublisherListing } from "@matrix-os/contracts/store";
import type { Loadable } from "./use-store-data.js";
import { Button } from "../Button.js";

const VISIBILITY_LABEL: Record<StorePublisherListing["visibility"], string> = { public: "Public", org: "Organization only", link: "Anyone with the link" };
const NOT_RECORDED = "Matrix hasn't recorded this for your listing yet.";

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
}

function ago(iso: string): string {
  const days = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 86_400_000));
  return days === 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
}

/**
 * Figma 79.19: a publisher's live listing. The banner, install total and rating come from the
 * publisher listing (its live release, never the newest submission); installs by day, sources and
 * latest ratings come from the host's analytics. Loading, a failed read and "not recorded yet" are
 * three different states (never zeros).
 */
export function StoreListingAnalyticsView({ listing, analytics, onBack, onNewVersion, onRetry }: {
  listing: StorePublisherListing;
  analytics: Loadable<StoreListingAnalytics | null>;
  onBack(): void;
  onNewVersion?(): void;
  onRetry?(): void;
}) {
  const data = analytics.status === "ready" ? analytics.value : null;
  const pending = analytics.status === "loading";
  // What a card says without data: loading, nothing (the failure has its own alert), or not recorded.
  const missing = pending ? <p className="mxst-muted">Loading…</p> : analytics.status === "error" ? null : <p className="mxst-muted">{NOT_RECORDED}</p>;
  const live = listing.status === "live";
  const max = data ? Math.max(1, ...data.daily.map(day => day.installs)) : 1;
  const change = data?.installs.change;
  return (
    <section className="mxst-analytics" aria-labelledby="mxst-analytics-title">
      <Button variant="ghost" size="sm" onClick={onBack}>← Your listings</Button>
      {live ? (
        <div className="mxst-analytics__live" role="status">
          <Check size={16} aria-hidden="true" />
          <span>
            <strong>{listing.name} is live in the Matrix Store</strong>
            <span className="mxst-muted">{[listing.live ? `Published ${shortDate(listing.live.publishedAt)}` : null, listing.live ? `version ${listing.live.version}` : null, VISIBILITY_LABEL[listing.visibility]].filter(Boolean).join(" · ")}</span>
          </span>
        </div>
      ) : null}
      {analytics.status === "error" ? (
        <div className="mxst-banner" role="alert">
          <p>Analytics couldn&apos;t load.</p>
          {onRetry ? <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button> : null}
        </div>
      ) : null}
      <header className="mxst-analytics__head">
        <span>
          <h2 id="mxst-analytics-title" className="mxst-page-title">{listing.name}</h2>
          <span className="mxst-muted">{data ? `Last ${data.days} days` : "All time"}</span>
        </span>
        {onNewVersion && live ? <Button variant="primary" size="sm" onClick={onNewVersion}><RefreshCw size={13} aria-hidden="true" /> New version</Button> : null}
      </header>
      <div className="mxst-analytics__stats">
        <section className="mxst-card" aria-label="Installs">
          <span className="mxst-muted">Installs</span>
          <strong className="mxst-analytics__number">{(data ? data.installs.total : listing.installCount).toLocaleString("en-US")}</strong>
          <span className={change != null && change > 0 ? "mxst-analytics__up" : "mxst-muted"}>
            {data ? (change == null ? `Last ${data.days} days` : `${change >= 0 ? "+" : ""}${Math.round(change * 100)}% vs the previous ${data.days} days`) : "All time"}
          </span>
        </section>
        <section className="mxst-card" aria-label="Rating">
          <span className="mxst-muted">Rating</span>
          <strong className="mxst-analytics__number">{listing.rating.count > 0 ? listing.rating.average.toFixed(1) : "—"}</strong>
          <span className="mxst-muted">{listing.rating.count > 0 ? `${listing.rating.count} rating${listing.rating.count === 1 ? "" : "s"}` : "No ratings yet"}</span>
        </section>
      </div>
      <div className="mxst-analytics__body">
        <section className="mxst-card" aria-labelledby="mxst-analytics-daily" aria-busy={pending || undefined}>
          <h3 id="mxst-analytics-daily" className="mxst-section-title">Installs by day</h3>
          {data && data.daily.length > 0 ? (
            <>
              <div className="mxst-analytics__bars" role="img" aria-label={`Installs by day, ${data.daily.length} days`}>
                {data.daily.map(day => <span key={day.date} data-bar="" title={`${day.date}: ${day.installs}`} style={{ height: `${Math.max(2, (day.installs / max) * 100)}%` }} />)}
              </div>
              <div className="mxst-analytics__axis mxst-muted"><span>{shortDate(data.daily[0]!.date)}</span><span>{shortDate(data.daily.at(-1)!.date)}</span></div>
            </>
          ) : missing}
        </section>
        <div className="mxst-analytics__side">
          <section className="mxst-card" aria-labelledby="mxst-analytics-sources" aria-busy={pending || undefined}>
            <h3 id="mxst-analytics-sources" className="mxst-section-title">Where installs came from</h3>
            {data && data.sources.length > 0 ? (
              <ul className="mxst-analytics__sources">
                {data.sources.map(source => (
                  <li key={source.label}>
                    <span className="mxst-analytics__source-label"><span>{source.label}</span><span className="mxst-muted">{Math.round(source.share * 100)}%</span></span>
                    <span className="mxst-analytics__meter" aria-hidden="true"><span style={{ width: `${source.share * 100}%` }} /></span>
                  </li>
                ))}
              </ul>
            ) : missing}
          </section>
          {data && data.latestRatings.length > 0 ? (
            <section className="mxst-card" aria-labelledby="mxst-analytics-ratings">
              <h3 id="mxst-analytics-ratings" className="mxst-section-title">Latest ratings</h3>
              <ul className="mxst-analytics__ratings">
                {data.latestRatings.map(rating => (
                  <li key={rating.at}>
                    <span className="mxst-analytics__stars" aria-label={`${rating.stars} of 5 stars`}>{"★".repeat(rating.stars)}{"☆".repeat(5 - rating.stars)}</span>
                    <span className="mxst-muted">{rating.text ? `“${rating.text}” · ` : ""}{ago(rating.at)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </section>
  );
}
