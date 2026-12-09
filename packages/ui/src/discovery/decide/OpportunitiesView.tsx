import { useCallback, useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { ideaConfidence, ideaScore, LEVEL_LABELS, sourceCount, type Idea, type IdeaInput, type Programme } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { EmptyTile } from "../empty/EmptyTiles.js";
import { IdeaDetail } from "./IdeaDetail.js";
import { IdeaForm } from "./IdeaForm.js";
import { OpportunityMatrix } from "./OpportunityMatrix.js";

/** 78.19 Opportunities: the impact × effort matrix and the ranked list; 78.20 detail beside it. */
export function OpportunitiesView({ client, programme, isAdmin, focusId }: { client: DiscoveryClient; programme: Programme; isAdmin: boolean; focusId?: string | null }) {
  const [ideas, setIdeas] = useState<Idea[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(focusId ?? null);
  const [editing, setEditing] = useState<Idea | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const items = (await client.ideas.list(programme.id, signal)).items;
      if (signal?.aborted) return;
      setIdeas(items);
      setSelectedId((current) => current ?? items.find((i) => i.status !== "declined")?.id ?? null);
    } catch (cause: unknown) {
      if (!signal?.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
  }, [client, programme.id]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const act = async (work: () => Promise<Idea>) => {
    setBusy(true);
    setError(null);
    try {
      const idea = await work();
      setSelectedId(idea.id);
      await load();
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
      await load();
    } finally {
      setBusy(false);
    }
  };

  const save = (input: IdeaInput) => {
    const target = editing;
    setEditing(null);
    void act(() => (target && target !== "new" ? client.ideas.update(programme.id, target.id, target.revision, input) : client.ideas.create(programme.id, input)));
  };

  if (error && !ideas) return <p className="mdisc-error" role="alert">{error}</p>;
  if (!ideas) return null;
  const live = ideas.filter((i) => i.status !== "declined");
  const selected = ideas.find((i) => i.id === selectedId) ?? null;
  const form = editing ? <IdeaForm initial={editing === "new" ? null : editing.input} teams={programme.teams} busy={busy} onCancel={() => setEditing(null)} onSave={save} /> : null;
  if (!ideas.length) {
    return <><div className="mdisc-tile-wrap"><EmptyTile kind="ideas" {...(isAdmin ? { onAction: () => setEditing("new") } : {})} actionDisabledReason="Only programme admins add ideas" /></div>{form}</>;
  }
  return (
    <div className="mdisc-results">
      <header className="mdisc-card-head">
        <h3>Opportunities</h3>
        <span className="mdisc-muted">{live.length} open · ranked by impact, effort and evidence</span>
        {isAdmin ? <button type="button" className="mdisc-button mdisc-button-dark mdisc-push" onClick={() => setEditing("new")}><Plus size={14} aria-hidden="true" /> Add one</button> : null}
      </header>
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      <div className="mdisc-row">
        <div className="mdisc-results">
          <section className="mdisc-card"><OpportunityMatrix ideas={live} selectedId={selectedId} onSelect={(i) => setSelectedId(i.id)} /></section>
          <section className="mdisc-card">
            <ol className="mdisc-ranked">
              {ideas.map((idea, index) => (
                <li key={idea.id}>
                  <button type="button" className="mdisc-opp-title" aria-current={idea.id === selectedId ? "true" : undefined} onClick={() => setSelectedId(idea.id)}>
                    <span className="mdisc-muted">{index + 1}</span>
                    <strong>{idea.input.title}</strong>
                    <span className="mdisc-muted">{LEVEL_LABELS[idea.input.impact as 1 | 2 | 3]} impact · {LEVEL_LABELS[idea.input.effort as 1 | 2 | 3]} effort · {sourceCount(idea.sources)} sources · {ideaConfidence(idea.sources)} confidence · score {ideaScore(idea.input, idea.sources).toFixed(1)}{idea.status === "declined" ? " · declined" : ""}</span>
                  </button>
                  <span className="mdisc-hours">{idea.input.hoursPerWeek === null ? "—" : `≈ ${idea.input.hoursPerWeek} h/week`}</span>
                </li>
              ))}
            </ol>
          </section>
        </div>
        {selected ? <IdeaDetail idea={selected} isAdmin={isAdmin} busy={busy} onEdit={() => setEditing(selected)} onStatus={(status, reason) => void act(() => client.ideas.setStatus(programme.id, selected.id, selected.revision, status, reason))} /> : <span />}
      </div>
      {form}
    </div>
  );
}
