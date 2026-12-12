import { useEffect, useState } from "react";
import type { HatchDraft } from "@matrix-os/contracts/rabbits";
import { Button } from "../../Button.js";
import { RabbitsClientError, type RabbitsClient } from "../rabbits-client.js";

export function HatchDraftRecovery({ client, onResume, onClose }: {
  client: RabbitsClient;
  onResume(draftId: string): void;
  onClose(): void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ client: RabbitsClient; attempt: number; drafts: HatchDraft[] | null }>();
  const current = result?.client === client && result.attempt === attempt ? result : undefined;

  useEffect(() => {
    const request = new AbortController();
    client.drafts.list(request.signal).then(drafts => {
      if (!request.signal.aborted) setResult({ client, attempt, drafts: drafts.filter(draft => !draft.hatchedRabbitId) });
    }, (error: unknown) => {
      if (request.signal.aborted) return;
      console.warn("[rabbits] Hatch recovery unavailable", error instanceof RabbitsClientError ? error.code : "UnknownError");
      setResult({ client, attempt, drafts: null });
    });
    return () => request.abort();
  }, [client, attempt]);

  return <section className="matrix-rabbit-templates" aria-label="Saved Hatch drafts">
    <header className="matrix-rabbits-header">
      <h1>Saved Hatch drafts</h1>
      <span className="matrix-rabbits-header-spacer" />
      <Button variant="ghost" onClick={onClose}>Back to templates</Button>
    </header>
    {!current ? <p role="status">Loading saved Hatch drafts…</p> : current.drafts === null
      ? <div role="alert">Saved Hatch drafts couldn't load. <Button variant="ghost" onClick={() => setAttempt(value => value + 1)}>Try again</Button></div>
      : current.drafts.length === 0 ? <p role="status">No unfinished Hatch drafts.</p>
        : <ul>{current.drafts.map(draft => <li key={draft.draftId}>
          <Button variant="ghost" onClick={() => onResume(draft.draftId)}>
            Resume {draft.payload.name || draft.payload.purpose || `untitled ${draft.source} rabbit`}
          </Button>
        </li>)}</ul>}
  </section>;
}
