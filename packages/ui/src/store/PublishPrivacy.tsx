import { useState } from "react";
import { STORE_FINDING_KINDS, isStoreFindingRemovable, type StoreFindingKind, type StorePublishDraft, type StoreScrubFinding } from "@matrix-os/contracts/store";
import { Button } from "../Button.js";

const ROW_LABEL: Record<keyof StorePublishDraft["scrub"]["rows"], string> = {
  clean_copy: "Made a clean copy", personal: "Personal data", secret: "Secrets and tokens", sample: "Sample records",
  private_file: "Private file references", credential: "Integration credentials",
};
const KIND_LABEL: Record<StoreFindingKind, string> = { personal: "Personal data", secret: "Secrets", sample: "Sample records", private_file: "Private files", credential: "Credentials" };

/** 79.15 Privacy check running (R-SC-4). A step that could not run says so; it is never shown as passed. */
export function PrivacyProgress({ draft }: { draft: StorePublishDraft }) {
  const scrub = draft.scrub;
  const running = scrub.status === "running";
  return (
    <section aria-labelledby="mxst-privacy" aria-live="polite">
      <h3 id="mxst-privacy" className="mxst-section-title">Privacy check {running ? "running" : scrub.status === "done" ? "finished" : ""}</h3>
      <p className="mxst-badge-line"><span className="mxst-badge">Runs on your computer</span> <span className="mxst-muted">Your app and its data stay on this computer.</span></p>
      {running ? <p className="mxst-muted">Chunk {scrub.chunk} of {Math.max(scrub.chunks, scrub.chunk)}{scrub.currentDir ? ` · ${scrub.currentDir}` : ""} · {scrub.filesTotal} files in all</p> : null}
      <ul className="mxst-check-rows">
        {(Object.keys(ROW_LABEL) as (keyof typeof ROW_LABEL)[]).map(row => {
          const state = scrub.rows[row];
          const detail = state.status === "done" ? (row === "clean_copy" ? `${state.found} files` : row === "sample" ? "Your rows stay here; the app ships with empty tables" : state.found === 0 ? "Nothing found" : `${state.found} found`)
            : state.status === "skipped" ? (state.reason === "no_tables" ? "No tables in this app" : "Not available") : state.status === "running" ? "Checking…" : "Waiting";
          return <li key={row} data-state={state.status}><span>{ROW_LABEL[row]}</span><span className="mxst-muted">{detail}</span></li>;
        })}
      </ul>
      {scrub.ai === "unavailable" ? <p className="mxst-muted mxst-note">The Matrix AI check for names and addresses in text isn't available on this computer yet. Matrix checked for emails, phone numbers, keys and private paths with its built-in detectors.</p> : null}
    </section>
  );
}

function findingAction(finding: StoreScrubFinding): "restore" | "remove" | null {
  if (finding.state === "blocked") return null;
  // A binary file's bytes cannot be rewritten: it is kept or left out, never "removed".
  if (!isStoreFindingRemovable(finding)) return null;
  if (finding.kind === "credential" || (finding.kind === "secret" && finding.confidence === "high")) return null;
  return finding.state === "kept" ? "remove" : finding.state === "removed" ? "restore" : null;
}

/** 79.16 Review removals and 79.23 blocked secrets (R-SC-6..9). */
export function PrivacyReview({ draft, busy, onDecide, onSeen, onLeaveOut, onCheckAgain, onContinue }: {
  draft: StorePublishDraft; busy: boolean;
  onDecide(finding: StoreScrubFinding, decision: "removed" | "kept"): void; onSeen(kind: StoreFindingKind): void;
  onLeaveOut(file: string): void; onCheckAgain(): void; onContinue(): void;
}) {
  const excluded = new Set(draft.excludedFiles);
  const included = draft.findings.filter(f => !excluded.has(f.file));
  const blocked = included.filter(f => f.state === "blocked");
  const groups = STORE_FINDING_KINDS.map(kind => ({ kind, items: included.filter(f => f.kind === kind) }));
  const checked = draft.scrub.filesChecked;
  const seen = new Set(draft.seenGroups);
  const [shown, setShown] = useState<Partial<Record<StoreFindingKind, number>>>({});
  return (
    <section aria-labelledby="mxst-review" className="mxst-review">
      <h3 id="mxst-review" className="mxst-section-title">Review what the check found</h3>
      <ul className="mxst-count-tiles">
        {groups.map(g => <li key={g.kind}><strong>{g.items.length}</strong><span>{KIND_LABEL[g.kind]}</span></li>)}
      </ul>
      {blocked.length > 0 ? (
        <div className="mxst-banner" role="alert">
          <strong>Blocks publish.</strong> {blocked.length === 1 ? "A key" : `${blocked.length} keys`} in built or vendor code can't be removed safely.
          {blocked.map(f => (
            <p key={f.id} className="mxst-blocked-row">
              <code>{f.file}:{f.line}</code> <span className="mxst-muted">{f.maskedBefore}</span>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => onLeaveOut(f.file)}>Leave the file out</Button>
              <span className="mxst-muted">or call the service through a Matrix integration instead of the key, rebuild, then</span>
              <Button variant="ghost" size="sm" disabled={busy} onClick={onCheckAgain}>Check again</Button>
            </p>
          ))}
        </div>
      ) : null}
      {included.length === 0 ? (
        <p className="mxst-muted" role="status">Nothing personal found in {checked} file{checked === 1 ? "" : "s"}.</p>
      ) : groups.filter(g => g.items.length > 0).map(group => (
        <section key={group.kind} className="mxst-finding-group" aria-label={KIND_LABEL[group.kind]}>
          <header className="mxst-finding-group__head">
            <h4>{KIND_LABEL[group.kind]} · {group.items.length}</h4>
            {seen.has(group.kind) ? <span className="mxst-muted">Reviewed</span>
              : <Button variant="ghost" size="sm" disabled={busy} onClick={() => onSeen(group.kind)}>Mark reviewed</Button>}
          </header>
          <ul className="mxst-findings">
            {group.items.slice(0, shown[group.kind] ?? 200).map(finding => {
              const action = findingAction(finding);
              const removable = isStoreFindingRemovable(finding);
              return (
                <li key={finding.id} className="mxst-finding" data-state={finding.state}>
                  <code>{finding.file}:{finding.line}</code>
                  {removable ? <span><span className="mxst-strike">{finding.maskedBefore}</span> → {finding.after}</span> : <span>{finding.why}</span>}
                  <span className="mxst-muted" title={finding.why}>{finding.state === "unseen" ? "Needs your choice" : finding.state === "blocked" ? "Blocks publish" : finding.state === "kept" ? "Kept" : "Removed"}</span>
                  {!removable ? (
                    <span className="mxst-finding__actions">
                      {finding.state === "unseen" ? <Button variant="secondary" size="sm" disabled={busy} onClick={() => onDecide(finding, "kept")}>Keep</Button> : null}
                      <Button variant="ghost" size="sm" disabled={busy} onClick={() => onLeaveOut(finding.file)}>Leave the file out</Button>
                    </span>
                  ) : finding.state === "unseen" ? (
                    <span className="mxst-finding__actions">
                      <Button variant="secondary" size="sm" disabled={busy} onClick={() => onDecide(finding, "removed")}>Remove</Button>
                      <Button variant="ghost" size="sm" disabled={busy} onClick={() => onDecide(finding, "kept")}>Keep</Button>
                    </span>
                  ) : action ? (
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => onDecide(finding, action === "restore" ? "kept" : "removed")}>{action === "restore" ? "Restore" : "Remove"}</Button>
                  ) : <span />}
                </li>
              );
            })}
          </ul>
          {group.items.length > (shown[group.kind] ?? 200) ? (
            <Button variant="ghost" size="sm" onClick={() => setShown(prev => ({ ...prev, [group.kind]: (prev[group.kind] ?? 200) + 200 }))}>
              Show {Math.min(200, group.items.length - (shown[group.kind] ?? 200))} more of {group.items.length}
            </Button>
          ) : null}
        </section>
      ))}
      {draft.findingsHidden ? <p className="mxst-muted">{draft.findingsHidden} more findings were already decided and aren't listed.</p> : null}
      <div className="mxst-dialog__actions">
        {/* R-SC-8: enabled only after every group was seen and nothing is unresolved or blocked. */}
        <Button variant="primary" size="sm" disabled={!draft.canSubmit.ok || busy} onClick={onContinue}>Looks good · continue</Button>
      </div>
    </section>
  );
}
