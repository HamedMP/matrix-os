import { useCallback, useEffect, useMemo, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { defaultInterviewDraft, type Interview, type Programme } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { EmptyTile } from "../empty/EmptyTiles.js";
import { StatusPill } from "../primitives/StatusPill.js";
import { useSingleKeyShortcut } from "../use-shortcut.js";
import { InterviewWizard } from "./InterviewWizard.js";
import { InterviewAnalyticsView } from "./InterviewAnalyticsView.js";
import { InviteManager } from "./InviteManager.js";
import { RespondentFlow } from "../respond/RespondentFlow.js";
import { useDiscoveryVoiceSurface } from "../respond/voice-surface.js";
import { memberTransport } from "../respond/transport.js";
import { ResultsView } from "../results/ResultsView.js";
import { SharedTranscripts } from "../results/SharedTranscripts.js";

type Mode = { kind: "list" } | { kind: "edit"; interview: Interview | null } | { kind: "detail"; interviewId: string } | { kind: "analytics" };

const STATUS_TONE = { draft: "neutral", published: "success", archived: "neutral" } as const;
const STATUS_LABEL = { draft: "Draft", published: "Published", archived: "Archived" } as const;
const ADMIN_TABS = [{ id: "invite", label: "Invite" }, { id: "mine", label: "My interview" }, { id: "responses", label: "Responses" }, { id: "results", label: "Results" }] as const;
const MEMBER_TABS = [{ id: "mine", label: "My interview" }] as const;
type DetailTab = (typeof ADMIN_TABS)[number]["id"];

/** Interviews for one programme: list, 78.2 create/edit, 78.3 invite. `N` starts a new interview. */
/** `changeSeq` bumps when the programme's events report changes: the list (never an open draft) reloads. */
export function InterviewsView({ client, programme, isAdmin, now, changeSeq = 0, startNewInterview = false }: { client: DiscoveryClient; programme: Programme; isAdmin: boolean; now: () => number; changeSeq?: number; startNewInterview?: boolean }) {
  const [items, setItems] = useState<Interview[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(() => isAdmin && startNewInterview ? { kind: "edit", interview: null } : { kind: "list" });

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const list = await client.interviews.list(programme.id, signal);
      setItems(list.items);
      setError(null);
    } catch (cause: unknown) {
      if (!signal?.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
  }, [client, programme.id]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, changeSeq]);

  const startNew = useCallback(() => { if (isAdmin) setMode({ kind: "edit", interview: null }); }, [isAdmin]);
  useSingleKeyShortcut("n", startNew, mode.kind === "list" && isAdmin);

  const upsert = (interview: Interview) => setItems((current) => [interview, ...(current ?? []).filter((item) => item.id !== interview.id)]);

  if (mode.kind === "edit") {
    return (
      <InterviewWizard
        client={client}
        programmeId={programme.id}
        teams={programme.teams}
        initial={{ interview: mode.interview, draft: mode.interview?.draft ?? defaultInterviewDraft(programme.teams) }}
        onSaved={(interview) => { upsert(interview); setMode({ kind: "edit", interview }); }}
        onPublished={(interview) => { upsert(interview); setMode({ kind: "detail", interviewId: interview.id }); }}
        onDetached={upsert}
        onClose={() => setMode({ kind: "list" })}
      />
    );
  }

  if (mode.kind === "analytics") return <InterviewAnalyticsView client={client} programmeId={programme.id} programmeTitle={programme.title} onBack={() => setMode({ kind: "list" })} />;
  if (mode.kind === "detail") {
    const interview = items?.find((item) => item.id === mode.interviewId);
    if (!interview) return null;
    return <InterviewDetail client={client} programme={programme} interview={interview} isAdmin={isAdmin} now={now} changeSeq={changeSeq} onBack={() => { setMode({ kind: "list" }); void load(); }} onEdit={() => setMode({ kind: "edit", interview })} />;
  }

  if (error) return <p className="mdisc-error" role="alert">{error}</p>;
  if (items === null) return null;
  if (items.length === 0) {
    return <div className="mdisc-tile-wrap"><EmptyTile kind="interviews" {...(isAdmin ? { onAction: startNew } : {})} actionDisabledReason="Only programme admins plan interviews" /></div>;
  }
  return <InterviewList items={isAdmin ? items : items.filter((item) => item.status === "published")} isAdmin={isAdmin} onNew={startNew} onAnalytics={() => setMode({ kind: "analytics" })} onOpen={(item) => setMode(item.status === "draft" && isAdmin ? { kind: "edit", interview: item } : { kind: "detail", interviewId: item.id })} />;
}

function InterviewList({ items, isAdmin, onNew, onOpen, onAnalytics }: { items: Interview[]; isAdmin: boolean; onNew: () => void; onOpen: (item: Interview) => void; onAnalytics: () => void }) {
  return (
    <div className="mdisc-interviews">
      <header className="mdisc-card-head">
        <h3>Interviews</h3>
        <span className="mdisc-muted">{items.length}</span>
        {isAdmin ? <button type="button" className="mdisc-button mdisc-push" onClick={onAnalytics}>Analytics</button> : null}
        {isAdmin ? <button type="button" className="mdisc-button mdisc-button-dark" onClick={onNew} title="New interview (N)"><Plus size={14} aria-hidden="true" /> New interview</button> : null}
      </header>
      <ul className="mdisc-interview-list">
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" className="mdisc-interview-row" onClick={() => onOpen(item)}>
              <strong>{item.draft.title || "Untitled interview"}</strong>
              <span className="mdisc-muted">{item.counts.done} done · {item.counts.in_progress} in progress · {Object.values(item.counts).reduce((a, b) => a + b, 0)} invited</span>
              <StatusPill tone={STATUS_TONE[item.status]}>{STATUS_LABEL[item.status]}</StatusPill>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function InterviewDetail({ client, programme, interview, isAdmin, now, changeSeq, onBack, onEdit }: {
  changeSeq: number;
  client: DiscoveryClient; programme: Programme; interview: Interview; isAdmin: boolean; now: () => number; onBack: () => void; onEdit: () => void;
}) {
  const [tab, setTab] = useState<DetailTab>(isAdmin ? "invite" : "mine");
  const tabs = isAdmin ? ADMIN_TABS : MEMBER_TABS;
  return (
    <div className="mdisc-detail">
      <header className="mdisc-card-head">
        <button type="button" className="mdisc-link" onClick={onBack}>Interviews</button>
        <span className="mdisc-muted">/</span>
        <h3>{interview.draft.title || "Untitled interview"}</h3>
        <span className="mdisc-muted">{STATUS_LABEL[interview.status]} · {interview.draft.interviewer.maxMinutes} min · {interview.draft.interviewer.name}</span>
        {isAdmin && interview.status !== "archived" ? <button type="button" className="mdisc-button mdisc-push" onClick={onEdit}><Pencil size={14} aria-hidden="true" /> Edit</button> : null}
        {isAdmin && interview.status === "published" ? <button type="button" className="mdisc-button mdisc-button-dark" onClick={() => setTab("mine")}>Start my own interview</button> : null}
      </header>
      <div className="mdisc-tabs" role="tablist" aria-label="Interview">
        {tabs.map((t) => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>)}
      </div>
      <DetailTabBody tab={tab} client={client} programme={programme} interview={interview} isAdmin={isAdmin} now={now} changeSeq={changeSeq} />
    </div>
  );
}

function DetailTabBody({ tab, client, programme, interview, isAdmin, now, changeSeq }: { tab: DetailTab; client: DiscoveryClient; programme: Programme; interview: Interview; isAdmin: boolean; now: () => number; changeSeq: number }) {
  const transport = useMemo(() => memberTransport(client, programme.id, interview.id), [client, programme.id, interview.id]);
  const voiceSurface = useDiscoveryVoiceSurface();
  if (tab === "mine") {
    if (interview.status !== "published") return <p className="mdisc-muted">Publish the interview to take it yourself.</p>;
    return <RespondentFlow transport={transport} interviewer={interview.draft.interviewer.name} title={interview.draft.title} voiceAvailable={voiceSurface !== null} now={now} />;
  }
  if (tab === "results") return isAdmin ? <ResultsView client={client} programmeId={programme.id} interviewId={interview.id} /> : null;
  if (tab === "responses") return isAdmin ? <SharedTranscripts client={client} programmeId={programme.id} interviewId={interview.id} /> : null;
  if (!isAdmin) return <p className="mdisc-muted">Only programme admins manage invitations.</p>;
  return <InviteManager client={client} programmeId={programme.id} interview={interview} teams={programme.teams} now={now} changeSeq={changeSeq} />;
}
