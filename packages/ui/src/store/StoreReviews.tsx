import { useCallback, useState } from "react";
import { storeErrorCopy, type StoreListingView, type StoreReviewPage } from "@matrix-os/contracts/store";
import { StoreRequestError, type StoreClient } from "./store-port.js";
import { useStoreLoad, type Loadable } from "./use-store-data.js";
import { useMorePages } from "./use-more-pages.js";
import { StoreShowMore } from "./StoreParts.js";
import { Button } from "../Button.js";

function Stars({ value }: { value: number }) {
  return <span className="mxst-stars" aria-label={`${value} out of 5`}>{"★".repeat(value)}<span aria-hidden="true" className="mxst-stars__off">{"★".repeat(5 - value)}</span></span>;
}

function ReviewsBody({ state, fetchPage }: { state: Loadable<StoreReviewPage>; fetchPage(cursor: string, signal: AbortSignal): Promise<StoreReviewPage> }) {
  if (state.status === "loading") return <p className="mxst-muted" aria-busy="true">Loading reviews…</p>;
  if (state.status === "error") return <p className="mxst-inline-error">Reviews are unavailable right now.</p>;
  if (state.value.rating.count === 0) return <p className="mxst-muted">No ratings yet.</p>;
  return <ReviewList first={state.value} fetchPage={fetchPage} />;
}

/** The latest two, then See all; See all follows the cursor page by page. */
function ReviewList({ first, fetchPage }: { first: StoreReviewPage; fetchPage(cursor: string, signal: AbortSignal): Promise<StoreReviewPage> }) {
  const [showAll, setShowAll] = useState(false);
  const more = useMorePages(first, fetchPage);
  const page = { ...first, items: more.items };
  return (
    <>
      <p><strong>★ {page.rating.average.toFixed(1)}</strong> <span className="mxst-muted">· {page.rating.count} rating{page.rating.count === 1 ? "" : "s"}</span></p>
      <ul className="mxst-review-list">
        {(showAll ? page.items : page.items.slice(0, 2)).map(item => (
          <li key={`${item.updatedAt}:${item.review.slice(0, 16)}`}><Stars value={item.rating} /> <span>{item.review}</span></li>
        ))}
      </ul>
      {!showAll && (page.items.length > 2 || more.hasMore) ? <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>See all</Button> : null}
      {showAll ? <StoreShowMore more={more} label="More reviews" /> : null}
    </>
  );
}

/** R-DT-4/R-DT-5: rating, the latest reviews with See all, and (for installers) a rating control. */
export function StoreReviews({ client, listing }: { client: StoreClient; listing: StoreListingView }) {
  const [state, reload] = useStoreLoad(`reviews:${listing.id}`, signal => client.reviews(listing.id, undefined, signal));
  const fetchPage = useCallback((cursor: string, signal: AbortSignal) => client.reviews(listing.id, cursor, signal), [client, listing.id]);
  return (
    <section aria-labelledby="mxst-reviews">
      <h3 id="mxst-reviews" className="mxst-section-title">Reviews</h3>
      <ReviewsBody state={state} fetchPage={fetchPage} />
      {listing.installed ? <RatingControl client={client} listing={listing} onSaved={reload} /> : null}
    </section>
  );
}

function RatingControl({ client, listing, onSaved }: { client: StoreClient; listing: StoreListingView; onSaved(): void }) {
  const [rating, setRating] = useState(0);
  const [review, setReview] = useState("");
  const [status, setStatus] = useState<{ kind: "idle" | "saving" | "saved" } | { kind: "error"; code: string }>({ kind: "idle" });
  const save = () => {
    if (rating < 1) return;
    setStatus({ kind: "saving" });
    client.setRating(listing.id, { type: "rate", rating, review: review.trim() || null }).then(
      () => { setStatus({ kind: "saved" }); onSaved(); },
      (error: unknown) => setStatus({ kind: "error", code: error instanceof StoreRequestError ? error.code : "unknown" }),
    );
  };
  return (
    <form className="mxst-rate" onSubmit={event => { event.preventDefault(); save(); }} aria-label={`Rate ${listing.name}`}>
      <div className="mxst-rate__stars" role="radiogroup" aria-label="Your rating">
        {[1, 2, 3, 4, 5].map(value => (
          <button key={value} type="button" role="radio" aria-checked={rating === value} aria-label={`${value} star${value === 1 ? "" : "s"}`} data-on={value <= rating ? "" : undefined} onClick={() => setRating(value)}>★</button>
        ))}
      </div>
      <textarea value={review} maxLength={500} placeholder="Write a review (optional)" aria-label="Your review" onChange={event => setReview(event.target.value)} />
      <div className="mxst-rate__foot">
        <span className="mxst-muted">{review.length} of 500</span>
        {status.kind === "saved" ? <span role="status">Thanks, your rating is saved.</span> : null}
        {status.kind === "error" ? <span role="alert" className="mxst-inline-error">{status.code === "forbidden" ? "Only people who installed this app can rate it." : storeErrorCopy(status.code)}</span> : null}
        <Button type="submit" variant="secondary" size="sm" disabled={rating < 1 || status.kind === "saving"}>Save rating</Button>
      </div>
    </form>
  );
}
