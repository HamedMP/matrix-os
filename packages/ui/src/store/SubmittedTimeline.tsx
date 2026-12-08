import { useEffect, useState } from "react";
import type { StorePublishDraft, StorePublisherListing } from "@matrix-os/contracts/store";
import type { StoreClient } from "./store-port.js";
import { shouldPollTimeline, timelineSteps } from "./submitted-timeline-model.js";
import { Button } from "../Button.js";

const POLL_MS = 5_000;

/** 79.18 Submitted, in review: polls the publisher listing while checks or review are pending. */
export function SubmittedTimeline({ client, draft, busy, onNewVersion }: { client: StoreClient; draft: StorePublishDraft; busy?: boolean; onNewVersion?(): void }) {
  const [listing, setListing] = useState<StorePublisherListing | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [tick, setTick] = useState(0);
  const listingId = draft.submission?.listingId;

  useEffect(() => {
    const controller = new AbortController();
    client.publisherListings(controller.signal).then(
      items => {
        if (controller.signal.aborted) return;
        setUnavailable(items === null);
        if (items) setListing(items.find(item => item.listingId === listingId) ?? null);
      },
      () => { if (!controller.signal.aborted) setUnavailable(true); },
    );
    return () => controller.abort();
  }, [client, listingId, tick]);

  const poll = shouldPollTimeline(listing);
  useEffect(() => {
    if (!poll) return;
    const timer = setTimeout(() => setTick(n => n + 1), POLL_MS);
    return () => clearTimeout(timer);
  }, [poll, tick]);

  const steps = timelineSteps(draft, listing);
  const live = steps[3]?.state === "done";
  return (
    <section aria-labelledby="mxst-submitted" className="mxst-form">
      <h3 id="mxst-submitted" className="mxst-section-title">{live ? <span className="mxst-settle">Live in the Matrix Store</span> : "Submitted"}</h3>
      {unavailable ? <p className="mxst-muted" role="status">Matrix can't reach the Store right now. Your submission is safe; status shows here when it's back.</p> : null}
      <ol className="mxst-timeline">
        {steps.map(step => <li key={step.label} data-state={step.state}><strong>{step.label}</strong>{step.detail ? <span className="mxst-muted"> · {step.detail}</span> : null}</li>)}
      </ol>
      {/* A new version is offered once this one is settled (live, rejected, withdrawn or replaced); live users keep it until the next passes. */}
      {onNewVersion && (live || steps[3]?.state === "failed" || steps[3]?.state === "skipped") ? (
        <div className="mxst-dialog__actions"><Button variant="secondary" size="sm" disabled={busy} onClick={onNewVersion}>Publish a new version</Button></div>
      ) : null}
    </section>
  );
}
