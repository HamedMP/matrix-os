import type { StoreClient } from "./store-port.js";
import { useStoreLoad } from "./use-store-data.js";
import { listingStateLine } from "./listing-state.js";

export function YourListings({ client }: { client: StoreClient }) {
  const [state] = useStoreLoad("publisher-listings", signal => client.publisherListings(signal));
  if (state.status !== "ready" || state.value === null || state.value.length === 0) return null;
  const listings = state.value;
  const installs = listings.reduce((sum, l) => sum + l.installCount, 0);
  return (
    <section aria-labelledby="mxst-your-listings" className="mxst-your-listings">
      <h3 id="mxst-your-listings" className="mxst-section-title">Your listings <span className="mxst-muted">· {listings.length} app{listings.length === 1 ? "" : "s"} · {installs} install{installs === 1 ? "" : "s"}</span></h3>
      <ul className="mxst-rows">
        {listings.map(listing => {
          const line = listingStateLine(listing);
          return (
            <li key={listing.listingId} className="mxst-row" data-tone={line.tone}>
              <span className="mxst-row__text"><strong>{listing.name}</strong><span className="mxst-meta">{line.detail}</span></span>
              <span className="mxst-state-pill" data-tone={line.tone}>{line.label}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
