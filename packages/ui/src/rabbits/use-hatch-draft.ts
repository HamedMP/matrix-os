import { useCallback, useEffect, useRef, useState } from "react";
import { HatchDraftIdSchema, type HatchCommitResponse, type HatchDraft, type HatchDraftPayload, type HatchStep } from "@matrix-os/contracts/rabbits";
import { randomUUID } from "../random-uuid.js";
import { RabbitsClientError, type RabbitsClient } from "./rabbits-client.js";
import { DEFAULT_HATCH_LOOK } from "./hatch/careers.js";
import { useRabbitWorkFields } from "./use-rabbit-work-fields.js";
import { hatchSettings, rebaseDraftEdits } from "./hatch-draft-edits.js";

export const HATCH_AUTOSAVE_MS = 400;
export type HatchDraftSource = { draftId: string; templateId?: never } | { templateId?: string; draftId?: never };

function assertPinnedDraft(draft: HatchDraft, draftId?: string): void {
  if (draftId !== undefined && (draft.draftId !== draftId || draft.hatchedRabbitId !== null)) throw new RabbitsClientError("not_found");
}

/**
 * Hatch input that failed to save after its flow closed (a save in flight at close, or the close-time flush).
 * Reopening that draft puts it back and saves it again. In memory only, per client (one per computer), capped.
 */
const UNSAVED_DRAFT_CAP = 10;
interface DraftEdits { base: HatchDraft; changes: HatchDraftPayload }
interface DraftConflict extends DraftEdits { mine: HatchDraftPayload; theirs: HatchDraftPayload }
const unsavedDraftsByClient = new WeakMap<RabbitsClient, Map<string, DraftEdits>>();
const closingDraftsByClient = new WeakMap<RabbitsClient, Map<string, Promise<unknown>>>();

function trackDraftClose(client: RabbitsClient, draftId: string, pending: Promise<unknown>): void {
  const closing = closingDraftsByClient.get(client) ?? new Map<string, Promise<unknown>>();
  closingDraftsByClient.set(client, closing);
  closing.delete(draftId);
  closing.set(draftId, pending);
  while (closing.size > UNSAVED_DRAFT_CAP) closing.delete(closing.keys().next().value!);
  const clear = () => { if (closing.get(draftId) === pending) closing.delete(draftId); };
  void pending.then(clear, (failure: unknown) => {
    console.warn("[rabbits] closing save failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
    clear();
  });
}

function keepUnsavedDraft(client: RabbitsClient, edits: DraftEdits): void {
  const unsaved = unsavedDraftsByClient.get(client) ?? new Map<string, DraftEdits>();
  unsavedDraftsByClient.set(client, unsaved);
  const draftId = edits.base.draftId;
  const previous = unsaved.get(draftId);
  const base = previous && previous.base.revision < edits.base.revision ? previous.base : edits.base;
  unsaved.delete(draftId);
  unsaved.set(draftId, { base, changes: { ...previous?.changes, ...edits.changes } });
  while (unsaved.size > UNSAVED_DRAFT_CAP) unsaved.delete(unsaved.keys().next().value!);
}
function takeUnsavedDraft(client: RabbitsClient, draftId: string): DraftEdits | undefined {
  const unsaved = unsavedDraftsByClient.get(client);
  const changes = unsaved?.get(draftId);
  unsaved?.delete(draftId);
  return changes;
}

/**
 * One server draft per hatch (FR-6). Input lives locally first (the preview
 * updates in the same render), then autosaves after 400 ms against the
 * draft's revision. Saves run one at a time; back and forward never lose input.
 */
export function useHatchDraft(client: RabbitsClient, { templateId, draftId }: HatchDraftSource = {}) {
  const [draft, setDraft] = useState<HatchDraft | null>(null);
  const [payload, setPayload] = useState<HatchDraftPayload>({});
  const [step, setStep] = useState<HatchStep>("purpose");
  const [error, setError] = useState<string | null>(null);
  const [hatching, setHatching] = useState(false);
  const [hasConflict, setHasConflict] = useState(false);
  const dirty = useRef<HatchDraftPayload>({});
  const latest = useRef<HatchDraft | null>(null);
  const chain = useRef<Promise<unknown> | null>(null);
  const conflict = useRef<DraftConflict | null>(null);
  const hatchingRef = useRef(false);
  // Once the flow has closed, a failed save keeps its input for the next open instead of losing it.
  const closed = useRef(false);
  // Lazy: one id per mounted hatch, never regenerated on re-render.
  const [createRequestId] = useState(() => `req_${randomUUID()}`);
  const [hatchRequestId] = useState(() => `req_${randomUUID()}`);

  // Bumped by Start over: discards the resumed draft and starts a fresh one.
  const [attempt, setAttempt] = useState(0);
  // Bumped by Try again after a failed start: same request id, so a create that did land is replayed, not doubled.
  const [startTry, setStartTry] = useState(0);
  const [resumed, setResumed] = useState(false);
  const [resumeChoices, setResumeChoices] = useState<HatchDraft[]>([]);

  const rebase = useCallback((edits: DraftEdits, current: HatchDraft) => {
    const rebased = rebaseDraftEdits(edits.base.payload, edits.changes, current.payload);
    conflict.current = rebased.conflict ? { ...edits, ...rebased } : null;
    setHasConflict(rebased.conflict);
    dirty.current = rebased.conflict ? {} : rebased.mine;
    setPayload({ ...current.payload, ...rebased.mine });
    return rebased.conflict;
  }, []);

  const adopt = useCallback((created: HatchDraft, wasResumed: boolean) => {
    latest.current = created;
    setDraft(created);
    setResumed(wasResumed);
    setResumeChoices([]);
    setError(null);
    if (wasResumed) setStep(created.step);
    // Restore unsaved edits after a failed close unless the server has already claimed the draft.
    const kept = created.hatchRequestId ? undefined : takeUnsavedDraft(client, created.draftId);
    if (kept) rebase({ ...kept, changes: { ...kept.changes, ...dirty.current } }, created);
    else setPayload({ ...created.payload, ...dirty.current });
  }, [client, rebase]);

  useEffect(() => {
    let cancelled = false;
    const request = new AbortController();
    const create = () => client.drafts.create(templateId
      ? { clientRequestId: `${createRequestId}_${attempt}`, source: "template", templateId }
      : { clientRequestId: `${createRequestId}_${attempt}`, source: "blank" });
    // Pick up the newest unfinished draft (for a template: of that same template, including one an interrupted
    // hatch holds) instead of using up another slot. Start over (attempt > 0) always starts fresh.
    const start = async () => {
      const closing = closingDraftsByClient.get(client);
      const pending = draftId !== undefined ? closing?.get(draftId) : undefined;
      if (pending) await Promise.allSettled([pending]);
      else if (draftId === undefined && closing?.size) await Promise.allSettled([...closing.values()]);
      if (cancelled) return;
      if (draftId !== undefined) {
        const existing = await client.drafts.get(HatchDraftIdSchema.parse(draftId), request.signal);
        if (cancelled) return;
        assertPinnedDraft(existing, draftId);
        adopt(existing, true);
        return;
      }
      if (attempt === 0) {
        const drafts = await client.drafts.list(undefined, templateId ? { templateId } : undefined);
        if (cancelled) return;
        const unfinished = drafts.find((entry) => entry.hatchedRabbitId === null &&
          (templateId ? entry.templateId === templateId : entry.source === "blank"));
        if (unfinished) return adopt(unfinished, true);
      }
      const created = await create();
      if (!cancelled) adopt(created, false);
    };
    start().catch(async (failure: unknown) => {
      if (cancelled) return;
      if (draftId !== undefined) {
        console.warn("[rabbits] pinned draft read failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
        setError("This Hatch draft couldn't be opened. Try again.");
        return;
      }
      if (failure instanceof RabbitsClientError && failure.code === "capacity") {
        // The cap spans all sources. Let the owner choose before opening a different workflow's draft.
        try {
          const choices = (await client.drafts.list()).filter((entry) => entry.hatchedRabbitId === null);
          if (cancelled) return;
          if (choices.length) {
            setResumeChoices(choices);
            setError("Your drafts are full. Choose a rabbit to continue.");
            return;
          }
        } catch (listFailure: unknown) {
          console.warn("[rabbits] draft list failed", listFailure instanceof RabbitsClientError ? listFailure.code : "UnknownError");
        }
      } else {
        console.warn("[rabbits] hatch start failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      }
      if (!cancelled) setError("Hatch couldn't start. Try again.");
    });
    return () => { cancelled = true; request.abort(); };
  }, [client, templateId, draftId, createRequestId, attempt, startTry, adopt]);

  /** After a failed start: tries the same start again (no draft is discarded). */
  const retryStart = useCallback(() => { setError(null); setStartTry((value) => value + 1); }, []);

  const update = useCallback((fields: HatchDraftPayload) => {
    // Nothing changes while the hatch commit reads the draft, or while an interrupted hatch holds it (claimed).
    if (hatchingRef.current || latest.current?.hatchRequestId || conflict.current) return;
    dirty.current = { ...dirty.current, ...fields };
    setPayload((current) => ({ ...current, ...fields }));
    setError(null);
  }, []);
  const work = useRabbitWorkFields(payload, update);
  const { invalid: invalidWork, reset: resetWork } = work;

  /** Discards this flow's own draft and starts fresh, after any save in flight. Never touches other drafts. */
  const startOver = useCallback(async () => {
    if (draftId !== undefined) return;
    const reset = (chain.current ?? Promise.resolve()).then(async () => {
      try {
        const target = latest.current;
        // Revision-checked: a draft another window saved since is not deleted (409), the user sees the latest.
        if (target) await client.drafts.discard(target.draftId, target.revision);
      } catch (failure: unknown) {
        console.warn("[rabbits] draft discard failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
        setError("That draft couldn't be cleared. Try again.");
        return;
      }
      latest.current = null;
      dirty.current = {};
      conflict.current = null;
      setHasConflict(false);
      setDraft(null);
      setPayload({});
      resetWork();
      setStep("purpose");
      setError(null);
      setAttempt((value) => value + 1);
    });
    chain.current = reset;
    await reset;
  }, [client, draftId, resetWork]);

  const closeUnavailablePin = useCallback((failure: unknown, current: HatchDraft): boolean => {
    if (draftId === undefined || latest.current?.draftId !== current.draftId || !(failure instanceof RabbitsClientError)
      || !["not_found", "invalid_request"].includes(failure.code)) return false;
    keepUnsavedDraft(client, { base: current, changes: dirty.current });
    dirty.current = {};
    latest.current = null;
    setDraft(null);
    setError("This Hatch draft couldn't be reopened. Try again.");
    return true;
  }, [client, draftId]);

  const saveNow = useCallback(async (nextStep?: HatchStep, afterConflict = false): Promise<HatchDraft | null> => {
    const current = latest.current;
    if (!current || conflict.current || draftId !== undefined && current.draftId !== draftId) return null;
    const changes = dirty.current;
    if (Object.keys(changes).length === 0 && (!nextStep || nextStep === current.step)) return current;
    dirty.current = {};
    try {
      const saved = await client.drafts.update(current.draftId, { baseRevision: current.revision, ...(nextStep ? { step: nextStep } : {}),
        ...(Object.keys(changes).length ? { payload: changes } : {}) });
      // A reply for a draft that Start over replaced is ignored.
      if (latest.current?.draftId !== current.draftId) return null;
      assertPinnedDraft(saved, draftId);
      latest.current = saved;
      setDraft(saved);
      return saved;
    } catch (failure: unknown) {
      // Keep the unsaved input: merge it back so the next save retries it.
      dirty.current = { ...changes, ...dirty.current };
      if (closeUnavailablePin(failure, current)) return null;
      if (failure instanceof RabbitsClientError && failure.code === "conflict" && !afterConflict) {
        // Another window saved this draft: take its newest version, keep this window's unsaved edits on top, retry once.
        try {
          const fresh = await client.drafts.get(current.draftId);
          if (latest.current?.draftId !== current.draftId) return null;
          assertPinnedDraft(fresh, draftId);
          latest.current = fresh;
          setDraft(fresh);
          const edits = { base: current, changes: dirty.current };
          if (rebase(edits, fresh)) {
            if (closed.current) keepUnsavedDraft(client, edits);
            return null;
          }
          setError("This draft changed in another window. Your latest edits are kept on top.");
          return saveNow(nextStep, true);
        } catch (reload: unknown) {
          if (closeUnavailablePin(reload, current)) return null;
          console.warn("[rabbits] draft reload failed", reload instanceof RabbitsClientError ? reload.code : "UnknownError");
        }
      }
      console.warn("[rabbits] draft save failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      // The flow already closed (a save in flight at close, or the close-time flush): keep the input for the next open.
      if (closed.current) {
        keepUnsavedDraft(client, { base: current, changes: dirty.current });
        dirty.current = {};
        return null;
      }
      setError("Your input is kept here, but it didn't save yet.");
      return null;
    }
  }, [client, closeUnavailablePin, draftId, rebase]);

  /** Saves queue behind each other, so autosave and step changes never race on a revision. */
  const save = useCallback((nextStep?: HatchStep): Promise<HatchDraft | null> => {
    const run = (chain.current ?? Promise.resolve()).then(() => saveNow(nextStep));
    chain.current = run;
    return run;
  }, [saveNow]);

  // Closing inside the autosave debounce still saves what was typed (queued after any save in flight).
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      const active = latest.current;
      if (!active) return;
      if (conflict.current) keepUnsavedDraft(client, conflict.current);
      if (Object.keys(dirty.current).length > 0 && !hatchingRef.current) {
        chain.current = (chain.current ?? Promise.resolve()).then(() => saveNow());
      }
      // Reopening first waits for the previous close to confirm or retain its exact in-flight edits.
      if (chain.current) trackDraftClose(client, active.draftId, chain.current);
    };
  }, [client, saveNow]);

  const payloadKey = JSON.stringify(payload);
  useEffect(() => {
    if (!draft || Object.keys(dirty.current).length === 0) return;
    const timer = setTimeout(() => { void save(); }, HATCH_AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [draft, payloadKey, save]);

  const go = useCallback((next: HatchStep) => {
    if (hatchingRef.current || latest.current?.hatchRequestId || conflict.current || (next === "hatch" && invalidWork)) return;
    setStep(next);
    void save(next);
  }, [save, invalidWork]);

  const resolveConflict = useCallback((choice: "mine" | "theirs") => {
    const saved = latest.current;
    const pending = conflict.current;
    if (!saved || !pending) return;
    conflict.current = null;
    dirty.current = pending[choice];
    setHasConflict(false);
    setError(null);
    resetWork();
    setPayload({ ...saved.payload, ...dirty.current });
    void save(step);
  }, [resetWork, save, step]);

  const hatch = useCallback(async (): Promise<HatchCommitResponse | null> => {
    if (hatchingRef.current || conflict.current || (invalidWork && !latest.current?.hatchRequestId)) return null;
    hatchingRef.current = true;
    setHatching(true);
    let submittedRequestId: string | undefined;
    // The commit joins the save queue, so no save can move the revision under it.
    const commit = (chain.current ?? Promise.resolve()).then(async () => {
      // An interrupted hatch holds the draft (claimed): finish it as it is, with its stored revision and request.
      const held = latest.current;
      if (!held || draftId !== undefined && held.draftId !== draftId) return null;
      if (held.hatchRequestId) {
        submittedRequestId = held.hatchRequestId;
        return client.drafts.hatch(held.draftId, { baseRevision: held.revision, clientRequestId: submittedRequestId });
      }
      // The preview shows the default look until one is chosen; hatch that same look.
      if (!latest.current?.payload.look && !dirty.current.look) dirty.current = { ...dirty.current, look: DEFAULT_HATCH_LOOK };
      const saved = await saveNow("hatch");
      if (!saved) return null;
      if (JSON.stringify(hatchSettings(saved.payload)) !== JSON.stringify(hatchSettings(payload))) {
        setError("These settings changed in another window. Review them before hatching.");
        return null;
      }
      submittedRequestId = hatchRequestId;
      return client.drafts.hatch(saved.draftId, { baseRevision: saved.revision, clientRequestId: submittedRequestId, confirmSettings: true });
    });
    // Later saves wait for the commit to settle; its failure is reported by the catch below, not by the queue.
    chain.current = commit.then(() => undefined, (failure: unknown) => {
      console.debug("[rabbits] save queue continues after hatch failure", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
    });
    try {
      return await commit;
    } catch (failure: unknown) {
      console.warn("[rabbits] hatch failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      const code = failure instanceof RabbitsClientError ? failure.code : null;
      setError(code === "invalid_request" ? "Give your rabbit a purpose first."
        : code === "conflict" ? "These settings changed in another window. Review them before hatching."
        : code === "capacity" ? "This computer has reached its rabbit limit (retired rabbits count too). Your draft is saved."
        : code === "unavailable" ? "This computer can't hatch rabbits right now (Matrix AI isn't running here). Your draft is saved."
        : "Hatch didn't finish. Try again.");
      // The server may now hold the draft for this hatch: read it so the flow shows that and offers to finish.
      const current = latest.current;
      if (current) {
        try {
          const fresh = await client.drafts.get(current.draftId);
          if (latest.current?.draftId !== current.draftId) return null;
          if (draftId === fresh.draftId && fresh.hatchedRabbitId && submittedRequestId && fresh.hatchRequestId === submittedRequestId) {
            setError(null);
            return { rabbitId: fresh.hatchedRabbitId, draftId: fresh.draftId, operation: "replayed" };
          }
          assertPinnedDraft(fresh, draftId);
          if (latest.current?.draftId === fresh.draftId) {
            latest.current = fresh;
            setDraft(fresh);
            // Show what the server now holds (another window may have changed it), with unsaved local edits on top,
            // so the next Hatch confirms exactly the settings on screen (Codex r5 P1-2).
            setPayload({ ...fresh.payload, ...dirty.current });
          }
        } catch (reload: unknown) {
          if (closeUnavailablePin(reload, current)) return null;
          console.warn("[rabbits] draft reload failed", reload instanceof RabbitsClientError ? reload.code : "UnknownError");
        }
      }
      return null;
    } finally {
      hatchingRef.current = false;
      setHatching(false);
    }
  }, [client, closeUnavailablePin, draftId, saveNow, hatchRequestId, invalidWork, payload]);

  // An interrupted hatch holds this draft: fields lock and the only action is to finish (or Start over later).
  const claimed = Boolean(draft?.hatchRequestId);
  return { ready: draft !== null, payload, work, step, error, hatching, resumed, claimed, hasConflict, update, go, hatch, startOver,
    retryStart, resolveConflict, resumeChoices, resumeDraft: (choice: HatchDraft) => adopt(choice, true) };
}
