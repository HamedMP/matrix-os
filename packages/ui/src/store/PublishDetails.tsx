import { useState } from "react";
import { STORE_CATEGORIES, StoreListingDetailsSchema, type StoreCategoryId, type StoreListingDetails, type StorePublishDraft } from "@matrix-os/contracts/store";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { StoreAppIcon } from "./StoreParts.js";
import { Button } from "../Button.js";

/** 79.13 Listing details, with a live counter and the store preview tile (R-PB-2). */
export function PublishDetails({ draft, busy, onSave }: { draft: StorePublishDraft; busy: boolean; onSave(listing: StoreListingDetails): void }) {
  // react-doctor-disable-next-line react-doctor/no-derived-useState -- an editable form seeded once per draft (the parent keys it by draft id); server echoes must not overwrite typing.
  const [listing, setListing] = useState(draft.listing);
  const valid = StoreListingDetailsSchema.safeParse(listing).success;
  return (
    <section className="mxs-publish-grid" aria-labelledby="mxs-publish-details">
      <form className="mxs-form" onSubmit={event => { event.preventDefault(); if (valid) onSave(listing); }}>
        <h3 id="mxs-publish-details" className="mxs-section-title">Listing details</h3>
        <label className="mxs-field">Name <span className="mxs-muted">{listing.name.length} of 40</span>
          <input value={listing.name} maxLength={40} onChange={e => setListing({ ...listing, name: e.target.value })} />
        </label>
        <div className="mxs-field">Category
          <Select value={listing.category} onValueChange={value => setListing({ ...listing, category: value as StoreCategoryId })}>
            <SelectTrigger size="sm" aria-label="Category"><SelectValue /></SelectTrigger>
            <SelectContent>{STORE_CATEGORIES.map(c => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <label className="mxs-field">Short description <span className="mxs-muted">{listing.tagline.length} of 80</span>
          <input value={listing.tagline} maxLength={80} onChange={e => setListing({ ...listing, tagline: e.target.value })} />
        </label>
        <label className="mxs-field">About <span className="mxs-muted">{listing.about.length} of 2,000</span>
          <textarea value={listing.about} maxLength={2000} rows={5} onChange={e => setListing({ ...listing, about: e.target.value })} />
        </label>
        <div className="mxs-dialog__actions"><Button type="submit" variant="primary" size="sm" disabled={!valid || busy}>Continue</Button></div>
      </form>
      <aside className="mxs-preview" aria-label="Store preview">
        <p className="mxs-muted">How people will see it</p>
        <article className="mxs-tile">
          <div className="mxs-tile__art"><StoreAppIcon src="" name={listing.name || "App"} size={56} /></div>
          <div className="mxs-tile__head"><h4 className="mxs-tile__name">{listing.name || "Your app"}</h4><span className="mxs-btn mxs-btn--soft" aria-hidden="true">Get</span></div>
          <p className="mxs-tile__tagline">{listing.tagline}</p>
        </article>
      </aside>
    </section>
  );
}

/** 79.14 Integrations found in the code, required or optional, and what Matrix checked (R-PB-4/5). */
export function PublishIntegrations({ draft, busy, onSave }: { draft: StorePublishDraft; busy: boolean; onSave(listing: StoreListingDetails): void }) {
  // react-doctor-disable-next-line react-doctor/no-derived-useState -- an editable form seeded once per draft (the parent keys it by draft id); server echoes must not overwrite typing.
  const [integrations, setIntegrations] = useState(draft.listing.integrations);
  const listing = { ...draft.listing, integrations };
  const valid = StoreListingDetailsSchema.safeParse(listing).success;
  return (
    <section aria-labelledby="mxs-publish-integrations" className="mxs-publish-grid">
      <div className="mxs-form">
        <h3 id="mxs-publish-integrations" className="mxs-section-title">Found in the code</h3>
        {integrations.length === 0 ? <p className="mxs-muted">This app doesn't call any integrations. It uses only its own tables.</p> : (
          <ul className="mxs-install-list">
            {integrations.map((integration, i) => (
              <li key={integration.service} className="mxs-permission">
                <strong>{integration.service.replace(/_/g, " ")}</strong>
                <span className="mxs-muted">{integration.actions.join(" · ")}</span>
                <label className="mxs-inline-check"><input type="checkbox" checked={!integration.required} onChange={e => setIntegrations(integrations.map((x, j) => j === i ? { ...x, required: !e.target.checked } : x))} /> Optional</label>
                {!integration.required ? (
                  <label className="mxs-field">Without it: <span className="mxs-muted">{integration.withoutIt.length} of 120</span>
                    <input value={integration.withoutIt} maxLength={120} placeholder="What stops working" onChange={e => setIntegrations(integrations.map((x, j) => j === i ? { ...x, withoutIt: e.target.value } : x))} />
                  </label>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <div className="mxs-dialog__actions"><Button variant="primary" size="sm" disabled={!valid || busy} onClick={() => onSave(listing)}>Continue</Button></div>
      </div>
      <aside className="mxs-preview" aria-labelledby="mxs-matrix-checked">
        <h3 id="mxs-matrix-checked" className="mxs-section-title">Matrix checked</h3>
        {/* R-PB-5: no pass over zero analyzed files. */}
        {!draft.analysis.ok || draft.analysis.filesAnalyzed === 0 ? <p className="mxs-inline-error" role="alert">Matrix couldn't read this app's code, so nothing was checked.</p> : (
          <>
            <p className="mxs-muted">Read {draft.analysis.filesAnalyzed} file{draft.analysis.filesAnalyzed === 1 ? "" : "s"}.</p>
            <ul className="mxs-highlights">
              <li>Runs in the sandboxed app runtime</li>
              {draft.analysis.notes.map(note => <li key={note}>{note}</li>)}
            </ul>
          </>
        )}
      </aside>
    </section>
  );
}
