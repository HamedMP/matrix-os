import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PROJECT_STAGE_LABELS, PROJECT_STAGES, type Project, type ProjectStage } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";

/** 78.22 Projects board: Discovery → Evaluation → Pilot → Deployment → Monitoring. Moves apply at once and reconcile on revision. */
export function ProjectsBoard({ client, programmeId, isAdmin }: { client: DiscoveryClient; programmeId: string; isAdmin: boolean }) {
  const [items, setItems] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = (await client.projects.list(programmeId, signal)).items;
      if (!signal?.aborted) setItems(next);
    } catch (cause: unknown) {
      if (!signal?.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
  }, [client, programmeId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const move = async (project: Project, stage: ProjectStage) => {
    setItems((current) => (current ?? []).map((p) => (p.ideaId === project.ideaId ? { ...p, stage } : p)));
    try {
      const saved = await client.projects.move(programmeId, project.ideaId, project.revision, stage);
      setItems((current) => (current ?? []).map((p) => (p.ideaId === saved.ideaId ? saved : p)));
      setError(null);
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError && cause.code === "revision_conflict" ? "Someone moved this card at the same time. The board shows their move." : cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
      await load();
    }
  };

  if (!items) return error ? <p className="mdisc-error" role="alert">{error}</p> : null;
  if (!items.length) return <div className="mdisc-empty-state"><strong>No projects yet</strong><p className="mdisc-muted">Open an idea in Opportunities and choose Make a project.</p></div>;
  return (
    <>
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      <div className="mdisc-board" role="list" aria-label="Projects board">
        {PROJECT_STAGES.map((stage, index) => {
          const cards = items.filter((p) => p.stage === stage);
          return (
            <section key={stage} className="mdisc-board-column" role="listitem" aria-label={PROJECT_STAGE_LABELS[stage]}>
              <header><strong>{PROJECT_STAGE_LABELS[stage]}</strong><span className="mdisc-muted">{cards.length}</span></header>
              {cards.map((card) => (
                <article key={card.ideaId} className="mdisc-board-card">
                  <strong>{card.title}</strong>
                  <span className="mdisc-muted mdisc-small">{card.evidence} {card.evidence === 1 ? "source" : "sources"}{card.teams.length ? ` · ${card.teams.join(", ")}` : ""}</span>
                  <span className="mdisc-muted mdisc-small">{card.worker ?? "No rabbit or app yet"}</span>
                  {isAdmin ? (
                    <span className="mdisc-inline-add">
                      <button type="button" className="mdisc-icon" aria-label={`Move ${card.title} back`} disabled={index === 0} onClick={() => void move(card, PROJECT_STAGES[index - 1]!)}><ChevronLeft size={14} /></button>
                      <button type="button" className="mdisc-icon" aria-label={`Move ${card.title} forward`} disabled={index === PROJECT_STAGES.length - 1} onClick={() => void move(card, PROJECT_STAGES[index + 1]!)}><ChevronRight size={14} /></button>
                    </span>
                  ) : null}
                </article>
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}
