import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Circle } from "lucide-react";
import { DEFAULT_VOICE_PERSONAS, InterviewDraftSchema, publishBlockers, type Interview, type InterviewDraft } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { stepComplete, WIZARD_STEPS } from "./draft-editing.js";
import { AudienceCard, BasicsCard, GoalsCard, InterviewerCard, PrivacyCard, TopicsCard, type DraftUpdate } from "./wizard-sections.js";

function usePersonas(client: DiscoveryClient): readonly string[] {
  const [personas, setPersonas] = useState<readonly string[]>(DEFAULT_VOICE_PERSONAS);
  useEffect(() => {
    const controller = new AbortController();
    client.programmes.personas(controller.signal).then((result) => setPersonas(result.items)).catch((cause: unknown) => {
      if (!controller.signal.aborted) console.warn("[discover] personas unavailable", cause instanceof Error ? cause.name : "UnknownError");
    });
    return () => controller.abort();
  }, [client]);
  return personas;
}

/** Save and publish with revision checks; a conflict keeps the local draft and surfaces both versions. */
function useDraftPersistence(client: DiscoveryClient, programmeId: string, initial: Interview | null, callbacks: { onSaved: (i: Interview) => void; onPublished: (i: Interview) => void; onDetached: (i: Interview) => void }) {
  const [saved, setSaved] = useState<Interview | null>(initial);
  const [busy, setBusy] = useState<"save" | "publish" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Interview | null>(null);
  const { onSaved, onPublished, onDetached } = callbacks;
  // A request that settles after this wizard closed may only refresh the list, never navigate
  // (navigation would replace whatever the person opened since).
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const run = useCallback(async (kind: "save" | "publish", draft: InterviewDraft, base: Interview | null) => {
    setBusy(kind);
    setError(null);
    try {
      let next = base ? await client.interviews.update(programmeId, base.id, base.revision, draft) : await client.interviews.create(programmeId, draft);
      if (mounted.current) {
        setSaved(next);
        setConflict(null);
      }
      if (kind === "publish" && next.status === "draft") next = await client.interviews.publish(programmeId, next.id, next.revision);
      if (!mounted.current) onDetached(next);
      else (kind === "publish" ? onPublished : onSaved)(next);
    } catch (cause: unknown) {
      if (!mounted.current) return;
      if (cause instanceof DiscoveryClientError && cause.code === "revision_conflict" && cause.currentInterview) setConflict(cause.currentInterview);
      else setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [client, programmeId, onSaved, onPublished, onDetached]);

  return { saved, setSaved, busy, error, conflict, setConflict, run };
}

/** 78.2 Interview create: Basics, Goals, Audience, Topics, Interviewer, plus Privacy. Every save is revision-checked. */
export function InterviewWizard({ client, programmeId, teams, initial, onSaved, onPublished, onDetached, onClose }: {
  client: DiscoveryClient;
  programmeId: string;
  teams: readonly string[];
  initial: { interview: Interview | null; draft: InterviewDraft };
  onSaved: (interview: Interview) => void;
  onPublished: (interview: Interview) => void;
  /** A save or publish that settled after the wizard closed: update lists only. */
  onDetached: (interview: Interview) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<InterviewDraft>(initial.draft);
  const personas = usePersonas(client);
  const persistence = useDraftPersistence(client, programmeId, initial.interview, { onSaved, onPublished, onDetached });
  const { saved, busy, error, conflict } = persistence;
  const update: DraftUpdate = useCallback((change) => setDraft(change), []);
  const valid = InterviewDraftSchema.safeParse(draft).success;
  const blockers = publishBlockers(draft);
  const publishLabel = saved?.status === "published" ? "Save changes" : "Publish";

  return (
    <div className="mdisc-wizard">
      <header className="mdisc-wizard-head">
        <strong>{saved?.draft.title || "New interview"}</strong>
        <ol className="mdisc-steps" aria-label="Steps">
          {WIZARD_STEPS.map((step, index) => {
            const done = stepComplete(draft, step.id);
            return <li key={step.id} className={done ? "mdisc-step-done" : undefined}>{done ? <CheckCircle2 size={12} aria-hidden="true" /> : <Circle size={12} aria-hidden="true" />}{index + 1} {step.label}</li>;
          })}
        </ol>
        <span className="mdisc-push" />
        <button type="button" className="mdisc-button" disabled={busy === "publish"} onClick={onClose}>Close</button>
        <button type="button" className="mdisc-button" disabled={!valid || busy !== null} onClick={() => void persistence.run("save", draft, saved)}>{busy === "save" ? "Saving…" : "Save draft"}</button>
        <button type="button" className="mdisc-button mdisc-button-dark" disabled={!valid || blockers.length > 0 || busy !== null} title={blockers.length ? `Add ${blockers.join(", ")} first` : undefined} onClick={() => void persistence.run("publish", draft, saved)}>{busy === "publish" ? "Publishing…" : publishLabel}</button>
      </header>
      {conflict ? (
        <div className="mdisc-banner" role="alert">
          Someone else changed this interview. Your version is still here.
          <button type="button" className="mdisc-button" onClick={() => { setDraft(conflict.draft); persistence.setSaved(conflict); persistence.setConflict(null); }}>Their change</button>
          <button type="button" className="mdisc-button mdisc-button-dark" onClick={() => void persistence.run("save", draft, conflict)}>Keep mine</button>
        </div>
      ) : null}
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      {/* Fields lock while publishing, so nothing typed during the request is lost when the wizard closes. */}
      <fieldset className="mdisc-wizard-grid mdisc-fieldset" disabled={busy === "publish"}>
        <div className="mdisc-wizard-main">
          <BasicsCard draft={draft} update={update} />
          <GoalsCard goals={draft.goals} update={update} />
          <AudienceCard teams={teams} audience={draft.audience} update={update} />
          <TopicsCard topics={draft.topics} update={update} />
        </div>
        <div className="mdisc-wizard-side">
          <InterviewerCard interviewer={draft.interviewer} personas={personas} update={update} />
          <PrivacyCard keepAudioOnHost={draft.privacy.keepAudioOnHost} update={update} />
        </div>
      </fieldset>
    </div>
  );
}
