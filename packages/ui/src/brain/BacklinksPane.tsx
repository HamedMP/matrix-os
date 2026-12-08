import { useEffect, useRef, useState } from "react";
import { FileText } from "lucide-react";
import { brainErrorCopy, type BrainBacklink, type BrainBacklinks } from "@matrix-os/contracts/brain";
import { BrainConflictError, BrainRequestError, type BrainClient } from "./brain-client.js";
import { noteBreadcrumb } from "./brain-format.js";
import { Highlighted } from "./highlight.js";

const RELOAD_DEBOUNCE_MS = 300;

export interface BacklinksPaneProps {
  client: Pick<BrainClient, "notes" | "vault">;
  path: string;
  /** Bumps on every note change the Brain stream reports; the pane reloads after it. */
  changeSeq: number;
  onOpenNote(path: string): void;
}

function copyFor(error: unknown): string {
  if (error instanceof BrainConflictError) return brainErrorCopy("conflict");
  return brainErrorCopy(error instanceof BrainRequestError ? error.code : undefined);
}

function BacklinkCard({ entry, onOpen }: { entry: BrainBacklink; onOpen(): void }) {
  return (
    <button type="button" className="mxb-backlink" onClick={onOpen}>
      <span className="mxb-backlink__title"><FileText size={13} aria-hidden="true" />{noteBreadcrumb(entry.path).join(" / ")}</span>
      <span className="mxb-backlink__snippet"><Highlighted snippet={entry.snippet} /></span>
    </button>
  );
}

/** Linked and unlinked mentions of the open note. Link writes one note at a time with its current etag. */
export function BacklinksPane({ client, path, changeSeq, onOpenNote }: BacklinksPaneProps) {
  const [data, setData] = useState<BrainBacklinks | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const request = useRef(0);
  const loaded = useRef(false);

  // The host keys this pane by note path, so a new note starts with fresh state.
  useEffect(() => {
    const id = ++request.current;
    const timer = setTimeout(() => {
      client.notes.backlinks(path).then((next) => {
        if (id !== request.current) return;
        loaded.current = true;
        setData(next);
        setError(null);
      }, (failure: unknown) => {
        if (id === request.current) setError(copyFor(failure));
      });
    }, loaded.current ? RELOAD_DEBOUNCE_MS : 0);
    return () => clearTimeout(timer);
  }, [client, path, changeSeq]);

  /** Links every unlinked mention in each source note: one read and one write per note, one note at a time
   * (sequential on purpose: each write needs that note's current etag, and a failure stops nothing else). */
  const link = async (sources: readonly BrainBacklink[]) => {
    setBusy(true);
    setNotice(null);
    let linked = 0;
    let notes = 0;
    let failed = 0;
    for (const source of sources) {
      try {
        const current = await client.vault.read(source.path);
        const result = await client.notes.linkMentions({ sourcePath: source.path, targetPath: path, baseEtag: current.etag });
        linked += result.linked;
        if (result.linked > 0) notes++;
      } catch (failure: unknown) {
        failed++;
        setError(copyFor(failure));
      }
    }
    setBusy(false);
    setNotice(failed > 0
      ? `Linked ${linked} ${linked === 1 ? "mention" : "mentions"}; ${failed} ${failed === 1 ? "note" : "notes"} changed and kept their text`
      : `Linked ${linked} ${linked === 1 ? "mention" : "mentions"} in ${notes} ${notes === 1 ? "note" : "notes"}`);
    const next = await client.notes.backlinks(path).catch((failure: unknown) => { setError(copyFor(failure)); return null; });
    if (next) setData(next);
  };

  const hidden = new Set(dismissed);
  const unlinked = (data?.unlinked ?? []).filter((entry) => !hidden.has(entry.path));
  return (
    <aside className="mxb-backlinks" aria-label="Backlinks">
      <h3 className="mxb-backlinks__heading">Backlinks <span className="mxb-backlinks__count">{data?.linked.length ?? ""}</span></h3>
      {!data && !error && <p className="mxb-backlinks__note">Looking for links…</p>}
      {error && <p className="mxb-backlinks__note mxb-backlinks__note--error" role="alert">{error}</p>}
      {data && data.linked.length === 0 && <p className="mxb-backlinks__note">No notes link here yet.</p>}
      <ul className="mxb-backlinks__list">
        {data?.linked.map((entry) => (
          <li key={entry.path}><BacklinkCard entry={entry} onOpen={() => onOpenNote(entry.path)} /></li>
        ))}
      </ul>
      {unlinked.length > 0 && (
        <>
          <h3 className="mxb-backlinks__heading">Unlinked mentions <span className="mxb-backlinks__count">{unlinked.length}</span></h3>
          <ul className="mxb-backlinks__list">
            {unlinked.map((entry) => (
              <li key={entry.path} className="mxb-backlinks__unlinked">
                <BacklinkCard entry={entry} onOpen={() => onOpenNote(entry.path)} />
                <span className="mxb-backlinks__row-actions">
                  <button type="button" className="mxb-button" disabled={busy} onClick={() => void link([entry])}>Link</button>
                  <button type="button" className="mxb-text-button" onClick={() => setDismissed([...dismissed, entry.path])}>Dismiss</button>
                </span>
              </li>
            ))}
          </ul>
          <div className="mxb-backlinks__actions">
            <button type="button" className="mxb-button" disabled={busy} onClick={() => void link(unlinked)}>Link all</button>
            <button type="button" className="mxb-text-button" onClick={() => setDismissed([...dismissed, ...unlinked.map((entry) => entry.path)])}>Dismiss</button>
          </div>
        </>
      )}
      {notice && <p className="mxb-backlinks__note" role="status">{notice}</p>}
    </aside>
  );
}
