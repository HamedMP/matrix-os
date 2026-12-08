import { useCallback, useEffect, useRef, useState } from "react";
import type { HatchCommitResponse, HatchDraft, HatchDraftPayload, HatchStep } from "@matrix-os/contracts/rabbits";
import { randomUUID } from "../random-uuid.js";
import { RabbitsClientError, type RabbitsClient } from "./rabbits-client.js";

export const HATCH_AUTOSAVE_MS = 400;

/**
 * One server draft per hatch (FR-6). Input lives locally first (the preview
 * updates in the same render), then autosaves after 400 ms against the
 * draft's revision. Saves run one at a time; back and forward never lose input.
 */
export function useHatchDraft(client: RabbitsClient, options: { templateId?: string } = {}) {
  const templateId = options.templateId;
  const [draft, setDraft] = useState<HatchDraft | null>(null);
  const [payload, setPayload] = useState<HatchDraftPayload>({});
  const [step, setStep] = useState<HatchStep>("purpose");
  const [error, setError] = useState<string | null>(null);
  const [hatching, setHatching] = useState(false);
  const dirty = useRef<HatchDraftPayload>({});
  const latest = useRef<HatchDraft | null>(null);
  const chain = useRef<Promise<unknown> | null>(null);
  // Lazy: one id per mounted hatch, never regenerated on re-render.
  const [createRequestId] = useState(() => `req_${randomUUID()}`);
  const [hatchRequestId] = useState(() => `req_${randomUUID()}`);

  useEffect(() => {
    let cancelled = false;
    client.drafts.create(templateId ? { clientRequestId: createRequestId, source: "template", templateId } : { clientRequestId: createRequestId, source: "blank" }).then(
      (created) => {
        if (cancelled) return;
        latest.current = created;
        setDraft(created);
        // A template (or a resumed draft) starts with the server's content; local edits made meanwhile win.
        setPayload((current) => ({ ...created.payload, ...current }));
      },
      (failure: unknown) => {
        const message = failure instanceof RabbitsClientError && failure.code === "capacity"
          ? "You have 10 unfinished rabbits. Resume or discard one first." : "Hatch couldn't start. Try again.";
        if (!cancelled) setError(message);
      },
    );
    return () => { cancelled = true; };
  }, [client, templateId, createRequestId]);

  const saveNow = useCallback(async (nextStep?: HatchStep): Promise<HatchDraft | null> => {
    const current = latest.current;
    if (!current) return null;
    const changes = dirty.current;
    if (Object.keys(changes).length === 0 && (!nextStep || nextStep === current.step)) return current;
    dirty.current = {};
    try {
      const saved = await client.drafts.update(current.draftId, { baseRevision: current.revision, ...(nextStep ? { step: nextStep } : {}),
        ...(Object.keys(changes).length ? { payload: changes } : {}) });
      latest.current = saved;
      setDraft(saved);
      return saved;
    } catch (failure: unknown) {
      // Keep the unsaved input: merge it back so the next save retries it.
      dirty.current = { ...changes, ...dirty.current };
      console.warn("[rabbits] draft save failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      setError("Your input is kept here, but it didn't save yet.");
      return null;
    }
  }, [client]);

  /** Saves queue behind each other, so autosave and step changes never race on a revision. */
  const save = useCallback((nextStep?: HatchStep): Promise<HatchDraft | null> => {
    const run = (chain.current ?? Promise.resolve()).then(() => saveNow(nextStep));
    chain.current = run;
    return run;
  }, [saveNow]);

  const payloadKey = JSON.stringify(payload);
  useEffect(() => {
    if (!draft || Object.keys(dirty.current).length === 0) return;
    const timer = setTimeout(() => { void save(); }, HATCH_AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [draft, payloadKey, save]);

  const update = useCallback((fields: HatchDraftPayload) => {
    dirty.current = { ...dirty.current, ...fields };
    setPayload((current) => ({ ...current, ...fields }));
    setError(null);
  }, []);

  const go = useCallback((next: HatchStep) => {
    setStep(next);
    void save(next);
  }, [save]);

  const hatch = useCallback(async (): Promise<HatchCommitResponse | null> => {
    setHatching(true);
    try {
      const saved = await save("hatch");
      if (!saved) return null;
      return await client.drafts.hatch(saved.draftId, { baseRevision: saved.revision, clientRequestId: hatchRequestId });
    } catch (failure: unknown) {
      console.warn("[rabbits] hatch failed", failure instanceof RabbitsClientError ? failure.code : "UnknownError");
      const code = failure instanceof RabbitsClientError ? failure.code : null;
      setError(code === "invalid_request" ? "Give your rabbit a purpose first."
        : code === "capacity" ? "You have 100 rabbits already. Retire one to hatch another."
        : code === "unavailable" ? "This computer can't hatch rabbits right now (Matrix AI isn't running here). Your draft is saved."
        : "Hatch didn't finish. Try again.");
      return null;
    } finally {
      setHatching(false);
    }
  }, [client, save, hatchRequestId]);

  return { ready: draft !== null, payload, step, error, hatching, update, go, hatch };
}
