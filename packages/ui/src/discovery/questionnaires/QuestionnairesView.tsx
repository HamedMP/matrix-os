import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import type { Programme, Questionnaire, QuestionnaireTemplate } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { EmptyTile } from "../empty/EmptyTiles.js";
import { StatusPill } from "../primitives/StatusPill.js";
import { QuestionnaireBuilder } from "./QuestionnaireBuilder.js";
import { QuestionnaireRespondent, type QuestionnaireTransport } from "./QuestionnaireRespondent.js";
import { QuestionnaireResponses } from "./QuestionnaireResponses.js";

type Mode = { kind: "list" } | { kind: "templates" } | { kind: "edit"; questionnaire: Questionnaire } | { kind: "responses"; questionnaire: Questionnaire } | { kind: "answer"; questionnaire: Questionnaire };

function memberQuestionnaireTransport(client: DiscoveryClient, programmeId: string, id: string): QuestionnaireTransport {
  return {
    mine: (signal) => client.questionnaires.mine(programmeId, id, signal),
    saveAnswer: async (questionId, answer) => { await client.questionnaires.saveAnswer(programmeId, id, questionId, answer); },
    submit: async () => { await client.questionnaires.submit(programmeId, id); },
  };
}

/** Questionnaires (R14–R16): templates, builder with preview, answering, responses. */
export function QuestionnairesView({ client, programme, isAdmin, desktopCapable }: { client: DiscoveryClient; programme: Programme; isAdmin: boolean; desktopCapable: boolean }) {
  const [items, setItems] = useState<Questionnaire[] | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setItems((await client.questionnaires.list(programme.id, signal)).items);
    } catch (cause: unknown) {
      if (!signal?.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
  }, [client, programme.id]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const back = () => { setMode({ kind: "list" }); void load(); };
  const create = async (input: { templateId: string } | { draft: { title: string; intro: string; team: string; questions: [] } }) => {
    try {
      setMode({ kind: "edit", questionnaire: await client.questionnaires.create(programme.id, input) });
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
  };

  if (mode.kind === "templates") return <TemplatePicker client={client} onPick={(templateId) => void create({ templateId })} onBlank={() => void create({ draft: { title: "", intro: "", team: "", questions: [] } })} onClose={back} />;
  if (mode.kind === "edit") return <QuestionnaireBuilder client={client} programmeId={programme.id} questionnaire={mode.questionnaire} onSaved={(q) => setItems((c) => (c ?? []).map((x) => (x.id === q.id ? q : x)))} onClose={back} />;
  if (mode.kind === "responses") return <div className="mdisc-detail"><BackLink onBack={back} title={mode.questionnaire.draft.title} /><QuestionnaireResponses client={client} programmeId={programme.id} questionnaireId={mode.questionnaire.id} questions={mode.questionnaire.draft.questions} teams={programme.teams} /></div>;
  if (mode.kind === "answer") return <div className="mdisc-detail"><BackLink onBack={back} title={mode.questionnaire.draft.title} /><AnswerPane client={client} programmeId={programme.id} questionnaire={mode.questionnaire} desktopCapable={desktopCapable} /></div>;

  if (error) return <p className="mdisc-error" role="alert">{error}</p>;
  if (items === null) return null;
  if (!items.length) {
    return <div className="mdisc-tile-wrap"><EmptyTile kind="responses" {...(isAdmin ? { onAction: () => setMode({ kind: "templates" }) } : {})} actionDisabledReason="Only programme admins create questionnaires" /></div>;
  }
  return (
    <div className="mdisc-interviews">
      <header className="mdisc-card-head">
        <h3>Questionnaires</h3>
        <span className="mdisc-muted">{items.length}</span>
        {isAdmin ? <button type="button" className="mdisc-button mdisc-button-dark mdisc-push" onClick={() => setMode({ kind: "templates" })}><Plus size={14} aria-hidden="true" /> New questionnaire</button> : null}
      </header>
      <ul className="mdisc-interview-list">
        {items.map((q) => (
          <li key={q.id}>
            <div className="mdisc-interview-row">
              <strong>{q.draft.title || "Untitled questionnaire"}</strong>
              <span className="mdisc-muted">{q.counts.done} done · {q.counts.open} open · {q.draft.questions.length} questions</span>
              <span className="mdisc-inline-add">
                <StatusPill tone={q.status === "published" ? "success" : "neutral"}>{q.status === "published" ? "Published" : q.status === "draft" ? "Draft" : "Closed"}</StatusPill>
                {isAdmin ? <button type="button" className="mdisc-button" onClick={() => setMode({ kind: "edit", questionnaire: q })}>Edit</button> : null}
                {isAdmin && q.status !== "draft" ? <button type="button" className="mdisc-button" onClick={() => setMode({ kind: "responses", questionnaire: q })}>Responses</button> : null}
                {q.status === "published" ? <button type="button" className="mdisc-button" onClick={() => setMode({ kind: "answer", questionnaire: q })}>Answer</button> : null}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AnswerPane({ client, programmeId, questionnaire, desktopCapable }: { client: DiscoveryClient; programmeId: string; questionnaire: Questionnaire; desktopCapable: boolean }) {
  const transport = useMemo(() => memberQuestionnaireTransport(client, programmeId, questionnaire.id), [client, programmeId, questionnaire.id]);
  return <QuestionnaireRespondent transport={transport} desktopCapable={desktopCapable} />;
}

function BackLink({ onBack, title }: { onBack: () => void; title: string }) {
  return <header className="mdisc-card-head"><button type="button" className="mdisc-link" onClick={onBack}>Questionnaires</button><span className="mdisc-muted">/</span><h3>{title || "Untitled questionnaire"}</h3></header>;
}

function TemplatePicker({ client, onPick, onBlank, onClose }: { client: DiscoveryClient; onPick: (id: string) => void; onBlank: () => void; onClose: () => void }) {
  const [templates, setTemplates] = useState<QuestionnaireTemplate[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    client.questionnaires.templates(controller.signal).then((r) => setTemplates(r.items)).catch((cause: unknown) => {
      if (!controller.signal.aborted) console.warn("[discover] templates unavailable", cause instanceof Error ? cause.name : "UnknownError");
    });
    return () => controller.abort();
  }, [client]);
  return (
    <div className="mdisc-detail">
      <header className="mdisc-card-head"><h3>Start from a template</h3><button type="button" className="mdisc-button mdisc-push" onClick={onClose}>Close</button></header>
      <div className="mdisc-paths mdisc-templates">
        {(templates ?? []).map((t) => (
          <article key={t.id} className="mdisc-path">
            <span className="mdisc-eyebrow">{t.team}</span>
            <h3>{t.title}</h3>
            <p>{t.intro}</p>
            <span className="mdisc-muted mdisc-small">{t.questions.length} questions</span>
            <button type="button" className="mdisc-button" onClick={() => onPick(t.id)}>Use this template</button>
          </article>
        ))}
        <article className="mdisc-path">
          <span className="mdisc-eyebrow">Blank</span>
          <h3>Start from scratch</h3>
          <p>Write your own questions.</p>
          <button type="button" className="mdisc-button" onClick={onBlank}>Start blank</button>
        </article>
      </div>
    </div>
  );
}
