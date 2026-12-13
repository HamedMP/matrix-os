import { useCallback, useEffect, useRef, useState } from "react";
import { storeErrorCopy, type StoreDraftPatch, type StorePublishDraft, type StorePublisherListing } from "@matrix-os/contracts/store";
import { PrivacyProgress, PrivacyReview } from "./PublishPrivacy.js";
import { SubmittedTimeline } from "./SubmittedTimeline.js";
import { YourListings } from "./YourListings.js";
import { StoreListingAnalyticsView } from "./StoreListingAnalytics.js";
import { PublishDetails, PublishIntegrations } from "./PublishDetails.js";
import { StoreRequestError, type StoreClient } from "./store-port.js";
import { useStoreLoad } from "./use-store-data.js";
import { Button } from "../Button.js";

type Step = "details" | "integrations" | "privacy" | "review" | "visibility" | "ready" | "submitted";
const STEPS: { id: Step; label: string }[] = [
  { id: "details", label: "Details" }, { id: "integrations", label: "Integrations" }, { id: "privacy", label: "Privacy check" },
  { id: "review", label: "Review" }, { id: "visibility", label: "Visibility" }, { id: "ready", label: "Submit" }, { id: "submitted", label: "In review" },
];

/** A patch without its base revision, kept as a union so each variant keeps its own fields. */
type DraftPatchBody = StoreDraftPatch extends infer P ? (P extends unknown ? Omit<P, "baseRevision"> : never) : never;

function codeOf(error: unknown): string { return error instanceof StoreRequestError ? error.code : "unknown"; }

function PickApp({ client, onPick, busy }: { client: StoreClient; onPick(slug: string): void; busy: boolean }) {
  const [apps, retry] = useStoreLoad("publish-apps", signal => client.publishApps(signal));
  return (
    <section className="mxst-publish-grid" aria-labelledby="mxst-pick">
      <div>
        <h3 id="mxst-pick" className="mxst-section-title">Pick the app <span className="mxst-badge">Free to publish</span></h3>
        {apps.status === "loading" ? <div className="mxst-pending" aria-busy="true" />
          : apps.status === "error" ? <div className="mxst-error" role="alert"><p>{storeErrorCopy(apps.code)}</p><Button variant="secondary" size="sm" onClick={retry}>Try again</Button></div>
          : apps.value.length === 0 ? <p className="mxst-muted">No apps you built yet. Ask Matrix to build one, then publish it here.</p>
          : (
            <ul className="mxst-rows">
              {apps.value.map(app => (
                <li key={app.slug} className="mxst-row">
                  <span className="mxst-row__text">
                    <strong>{app.name}</strong>
                    <span className="mxst-meta">{app.tables} table{app.tables === 1 ? "" : "s"}{app.updatedAt ? ` · updated ${new Date(app.updatedAt).toLocaleDateString()}` : ""}{app.draftId ? " · Draft" : ""}</span>
                    {app.blockedReason === "needs_server" ? <span className="mxst-inline-error">This app needs a server and can't be published yet.</span> : null}
                    {app.blockedReason === "reserved_name" ? <span className="mxst-inline-error">Matrix already has an app with this name. Rename this app's folder to publish it.</span> : null}
                  </span>
                  <Button variant="secondary" size="sm" disabled={busy || app.blockedReason !== null} onClick={() => onPick(app.slug)}>{app.draftId ? "Continue" : "Publish"}</Button>
                </li>
              ))}
            </ul>
          )}
      </div>
      <aside className="mxst-preview" aria-label="How publishing works">
        <h3 className="mxst-section-title">How publishing works</h3>
        <ol className="mxst-highlights">
          {/* Figma 79.12 copy, except: "Public, org-only, or link-only." waits until org-only and link-only work (Codex P0-4), and a blocked secret can't be restored, only fixed or left out (Codex r6 P2). */}
          <li>Local privacy scrub removes secrets before publish.</li>
          <li>You review every removal before it publishes.</li>
          <li>Automated checks · first public release human-reviewed.</li>
        </ol>
      </aside>
    </section>
  );
}

/**
 * Who a listing can be published to. The platform accepts Public only: an org-only or link-only
 * listing has no way yet for anyone but its publisher to install it, so those are shown and
 * cannot be chosen.
 */
const VISIBILITY_OPTIONS: { id: StorePublishDraft["visibility"]; label: string; detail: string; available: boolean }[] = [
  { id: "public", label: "Public", detail: "Anyone can find it in the Matrix Store.", available: true },
  { id: "org", label: "Your org only", detail: "Only people in your org can see and install it.", available: false },
  { id: "link", label: "Anyone with the link", detail: "Not listed; people need the link.", available: false },
];
const canPublishAs = (visibility: StorePublishDraft["visibility"]) => VISIBILITY_OPTIONS.some(option => option.id === visibility && option.available);

function Visibility({ draft, busy, onSave }: { draft: StorePublishDraft; busy: boolean; onSave(visibility: StorePublishDraft["visibility"], autoUpdate: boolean): void }) {
  // A draft saved with a choice that is not available opens on Public.
  const [visibility, setVisibility] = useState<StorePublishDraft["visibility"]>(canPublishAs(draft.visibility) ? draft.visibility : "public");
  return (
    <section aria-labelledby="mxst-visibility" className="mxst-form">
      <h3 id="mxst-visibility" className="mxst-section-title">Who can get it</h3>
      <div role="radiogroup" aria-labelledby="mxst-visibility" className="mxst-radio-list">
        {VISIBILITY_OPTIONS.map(option => (
          <label key={option.id} className="mxst-radio" data-disabled={option.available ? undefined : "true"}>
            <input type="radio" name="visibility" disabled={!option.available} checked={visibility === option.id} onChange={() => setVisibility(option.id)} /> <strong>{option.label}</strong> <span className="mxst-muted">{option.detail}</span>
            {option.available ? null : <> <span className="mxst-badge">Coming soon</span></>}
          </label>
        ))}
      </div>
      {/* Nothing delivers an update automatically yet, so the choice is shown, off, and saved off. */}
      <label className="mxst-inline-check" data-disabled="true"><input type="checkbox" checked={false} disabled readOnly aria-describedby="mxst-auto-update-note" /> Send updates automatically</label>
      <p id="mxst-auto-update-note" className="mxst-muted">Not available yet. People who install your app choose when to update it.</p>
      <p className="mxst-muted">Every listing gets automated checks. Public apps also get a human review on first publish.</p>
      <div className="mxst-dialog__actions"><Button variant="primary" size="sm" disabled={busy} onClick={() => onSave(visibility, false)}>Continue</Button></div>
    </section>
  );
}

/**
 * The check keeps running if this view closes; while it is open, progress is polled. A failed poll
 * shows why and tries again with a growing delay, so the view never stalls on "running".
 */
function useDraftCheckPolling(client: StoreClient, draft: StorePublishDraft | null, onDraft: (next: StorePublishDraft) => void, onNotice: (notice: string | null) => void) {
  const [pollFailures, setPollFailures] = useState(0);
  useEffect(() => {
    if (draft?.scrub.status !== "running") return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      client.draftGet(draft.id, controller.signal).then(
        next => { if (controller.signal.aborted) return; setPollFailures(0); onNotice(null); onDraft(next); },
        (error: unknown) => { if (controller.signal.aborted) return; onNotice(`${storeErrorCopy(codeOf(error))} Trying again…`); setPollFailures(n => n + 1); },
      );
    }, pollFailures === 0 ? 500 : Math.min(15_000, 1000 * 2 ** Math.min(pollFailures, 4)));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, draft, pollFailures, onDraft, onNotice]);
}

/** Where the stepper stands: a submitted draft shows Submitted; a finished check lands on Review. */
function currentStep(draft: StorePublishDraft, step: Step | null): Step {
  if (draft.submission) return "submitted";
  if (step === "submitted") return draft.step;
  if (step) return step;
  if (draft.scrub.status === "running") return "privacy";
  return draft.step === "privacy" && draft.scrub.status === "done" ? "review" : draft.step;
}

/** The Publishing tab (79.12-79.17). Desktop surfaces only (spec 2786 Q6 parity exception for drafting). */
export function Publishing({ client }: { client: StoreClient }) {
  const [draft, setDraft] = useState<StorePublishDraft | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [analyticsFor, setAnalyticsFor] = useState<StorePublisherListing | null>(null);
  // Bumped when the owner leaves a draft: replies to actions started before that are dropped, so a
  // slow save or submit never reopens a draft the owner closed.
  const session = useRef(0);

  const onPolled = useCallback((next: StorePublishDraft) => { setDraft(next); if (next.scrub.status === "done") setStep("review"); }, []);
  useDraftCheckPolling(client, draft, onPolled, setNotice);

  const run = async (action: () => Promise<StorePublishDraft>, nextStep?: Step) => {
    const started = session.current;
    const current = () => session.current === started;
    setBusy(true); setNotice(null);
    try { const next = await action(); if (!current()) return; setDraft(next); if (nextStep) setStep(nextStep); }
    catch (error) {
      if (!current()) return;
      const code = codeOf(error);
      // On a conflict the user's view is refreshed from the server and told why; nothing silently reverts.
      if (code === "conflict" && draft) {
        setNotice("Changed elsewhere · Review");
        try { const reloaded = await client.draftGet(draft.id, new AbortController().signal); if (current()) setDraft(reloaded); }
        catch (reloadError) { console.warn("[store] draft reload failed", codeOf(reloadError)); }
      } else setNotice(storeErrorCopy(code));
    } finally { setBusy(false); }
  };
  // All apps is disabled while busy, so leaving never strands a busy flag.
  const leave = () => { session.current += 1; setDraft(null); setStep(null); };
  // The gateway keeps a few open drafts; discarding frees one (a submitted listing stays in Your listings).
  const discard = async () => {
    if (!draft) return;
    setBusy(true); setNotice(null);
    try { await client.draftDiscard(draft.id); leave(); }
    catch (error) { setNotice(storeErrorCopy(codeOf(error))); }
    finally { setBusy(false); }
  };
  const patch = (body: DraftPatchBody, nextStep?: Step) => draft && run(() => client.draftPatch(draft.id, { ...body, baseRevision: draft.revision } as StoreDraftPatch), nextStep);

  if (!draft && analyticsFor) {
    return (
      <ListingAnalyticsRoute client={client} listing={analyticsFor} onBack={() => setAnalyticsFor(null)}
        onNewVersion={() => { const slug = analyticsFor.slug; setAnalyticsFor(null); void run(() => client.draftCreate(slug, { newVersion: true })).then(() => setStep(null)); }} />
    );
  }
  if (!draft) {
    return (
      <>
        <YourListings client={client} onAnalytics={setAnalyticsFor} />
        <PickApp client={client} busy={busy} onPick={slug => run(() => client.draftCreate(slug)).then(() => setStep(null))} />
        {notice ? <p className="mxst-inline-error" role="alert">{notice}</p> : null}
      </>
    );
  }
  const current = currentStep(draft, step);
  const index = STEPS.findIndex(s => s.id === current);
  return (
    <section className="mxst-publishing" aria-labelledby="mxst-publishing-title">
      <PublishHeader name={draft.listing.name} index={index} busy={busy} submitted={Boolean(draft.submission)} onBack={leave} onDiscard={discard}
        onStep={!draft.submission && draft.scrub.status !== "running" && !busy ? (s => setStep(s)) : undefined} />
      {notice ? <p className="mxst-banner" role="alert">{notice}</p> : null}
      <PublishStep current={current} draft={draft} busy={busy} client={client} run={run} patch={patch} setStep={setStep} onSaved={setDraft} />
    </section>
  );
}

/** Earlier steps stay reachable: a done step is a button back to it (not after submitting, not mid-check). */
function PublishHeader({ name, index, busy, submitted, onBack, onDiscard, onStep }: { name: string; index: number; busy: boolean; submitted: boolean; onBack(): void; onDiscard(): void; onStep?: (step: Step) => void }) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  return (
    <>
      <header className="mxst-publishing__head">
        <h2 id="mxst-publishing-title" className="mxst-page-title">Publish {name}</h2>
        <span className="mxst-publishing__head-actions">
          {confirmDiscard ? (
            <>
              <span className="mxst-muted">{submitted ? "Close this draft? The listing stays in Your listings." : "Discard this draft? The app itself is not changed."}</span>
              <Button variant="secondary" size="sm" disabled={busy} onClick={onDiscard}>{submitted ? "Close draft" : "Discard"}</Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmDiscard(false)}>Cancel</Button>
            </>
          ) : <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmDiscard(true)}>{submitted ? "Close draft" : "Discard draft"}</Button>}
          <Button variant="ghost" size="sm" disabled={busy} onClick={onBack}>All apps</Button>
        </span>
      </header>
      <ol className="mxst-stepper" aria-label="Publish steps">
        {STEPS.map((s, i) => {
          const dot = <span className="mxst-stepper__dot" aria-hidden="true">{i < index ? "✓" : i + 1}</span>;
          return (
            <li key={s.id} data-state={i < index ? "done" : i === index ? "current" : "todo"} aria-current={i === index ? "step" : undefined}>
              {i < index && onStep && s.id !== "submitted" ? <button type="button" className="mxst-stepper__back" onClick={() => onStep(s.id)}>{dot}{s.label}</button> : <>{dot}{s.label}</>}
            </li>
          );
        })}
      </ol>
    </>
  );
}

function PublishStep({ current, draft, busy, client, run, patch, setStep, onSaved }: {
  current: Step; draft: StorePublishDraft; busy: boolean; client: StoreClient; onSaved(saved: StorePublishDraft): void;
  run(action: () => Promise<StorePublishDraft>, nextStep?: Step): Promise<void>;
  patch(body: DraftPatchBody, nextStep?: Step): Promise<void> | null;
  setStep(step: Step): void;
}) {
  switch (current) {
    case "details":
      return <PublishDetails key={`${draft.id}:${draft.revision}`} draft={draft} busy={busy} onSave={listing => patch({ type: "details", listing }, "integrations")} />;
    case "integrations":
      return <PublishIntegrations key={`${draft.id}:${draft.revision}`} draft={draft} busy={busy} onSave={listing => run(async () => {
        const saved = await client.draftPatch(draft.id, { type: "details", baseRevision: draft.revision, listing });
        // The save is kept even if starting the check fails, so a retry uses the saved revision.
        onSaved(saved);
        return client.draftAction(saved.id, "scrub");
      }, "privacy")} />;
    case "privacy":
      return (
        <>
          <PrivacyProgress draft={draft} />
          {draft.scrub.status !== "running" ? <div className="mxst-dialog__actions"><Button variant="primary" size="sm" disabled={busy} onClick={() => run(() => client.draftAction(draft.id, "scrub"))}>{draft.scrub.status === "paused" || draft.scrub.status === "failed" ? "Resume the check" : "Run the privacy check"}</Button></div> : null}
        </>
      );
    case "review":
      return (
        <PrivacyReview draft={draft} busy={busy}
          onDecide={(finding, decision) => patch({ type: "decide", findingId: finding.id, decision })}
          onSeen={group => patch({ type: "seen", group })}
          onLeaveOut={file => patch({ type: "leave_out", file })}
          onCheckAgain={() => run(async () => {
            const refreshed = await client.draftAction(draft.id, "refresh");
            // The refresh advanced the revision and cleared the changed files' checks: keep it even if the check cannot start.
            onSaved(refreshed);
            return client.draftAction(refreshed.id, "scrub");
          }, "privacy")}
          onContinue={() => setStep("visibility")} />
      );
    case "visibility":
      return <Visibility key={`${draft.id}:${draft.revision}`} draft={draft} busy={busy} onSave={(visibility, autoUpdate) => patch({ type: "visibility", visibility, autoUpdate }, "ready")} />;
    case "ready":
      return <ReadyToSubmit draft={draft} busy={busy} onSubmit={() => run(() => client.draftAction(draft.id, "submit"), "submitted")} />;
    case "submitted":
      return <SubmittedTimeline client={client} draft={draft} busy={busy} onNewVersion={() => run(() => client.draftAction(draft.id, "new-version"), "details")} />;
    default: {
      const exhaustive: never = current;
      return exhaustive;
    }
  }
}

function ReadyToSubmit({ draft, busy, onSubmit }: { draft: StorePublishDraft; busy: boolean; onSubmit(): void }) {
  const removed = draft.findings.filter(f => f.state === "removed").length;
  const kept = draft.findings.filter(f => f.state === "kept").length;
  const publishable = canPublishAs(draft.visibility);
  return (
    <section aria-labelledby="mxst-ready" className="mxst-form">
      <h3 id="mxst-ready" className="mxst-section-title">Ready to submit</h3>
      <ul className="mxst-highlights">
        <li>Visibility: {draft.visibility === "public" ? "Public" : draft.visibility === "org" ? "Your org only" : "Anyone with the link"}</li>
        <li>Integrations: {draft.listing.integrations.length === 0 ? "none" : draft.listing.integrations.map(i => `${i.service} (${i.required ? "required" : "optional"})`).join(", ")}</li>
        <li>Privacy check: {removed} removed · {kept} kept · {draft.scrub.filesChecked} files checked</li>
      </ul>
      <p className="mxst-muted">Matrix uploads the checked copy only. Every listing gets automated checks{draft.visibility === "public" ? ", and a public app gets a human review on first publish" : ""}.</p>
      {publishable ? null : <p className="mxst-inline-error" role="alert">Sharing with your org only or by link is coming soon. Choose Public in Visibility to submit.</p>}
      <div className="mxst-dialog__actions"><Button variant="primary" size="sm" disabled={busy || !draft.canSubmit.ok || !publishable} onClick={onSubmit}>Submit for review</Button></div>
    </section>
  );
}

function ListingAnalyticsRoute({ client, listing, onBack, onNewVersion }: { client: StoreClient; listing: StorePublisherListing; onBack(): void; onNewVersion(): void }) {
  const [analytics, retry] = useStoreLoad(`listing-analytics:${listing.listingId}`, signal => client.listingAnalytics(listing.listingId, signal));
  return <StoreListingAnalyticsView listing={listing} analytics={analytics} onBack={onBack} onNewVersion={onNewVersion} onRetry={retry} />;
}
