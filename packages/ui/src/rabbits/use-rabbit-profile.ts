import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { RabbitLifeEvent, RabbitMemoryItem } from "@matrix-os/contracts/rabbits";
import { RabbitsClientError, type RabbitMutation, type RabbitsClient } from "./rabbits-client.js";
import { initialProfileEdit, pendingPatch, profileEditReducer, visibleProfile, type RabbitProfileFields } from "./profile-edit.js";
import type { RabbitAutonomyChange } from "./AutonomyControl.js";
import type { RabbitPatchRequest, RabbitProfile } from "@matrix-os/contracts/rabbits";
import { useRabbitWorkFields } from "./use-rabbit-work-fields.js";

export const PROFILE_SAVE_DEBOUNCE_MS = 400;

const SAFE_ERROR = "That didn't save. Your change is still here; try again.";
const ACTION_CONFLICT = "That changed somewhere else first. Check it and try again.";

function autonomyTargetUnchanged(change: RabbitAutonomyChange, before: RabbitProfile, after: RabbitProfile): boolean {
  if (change.kind === "level") return before.autonomy === after.autonomy;
  if (change.rule === null) {
    if (before.autonomy !== after.autonomy) return false;
    if (change.action.startsWith("edit_path:")) {
      // Other file globs can cover the same paths. Review the current rules before accepting inherited access.
      const oldPaths = Object.keys(before.actionOverrides).filter((action) => action.startsWith("edit_path:"));
      const newPaths = Object.keys(after.actionOverrides).filter((action) => action.startsWith("edit_path:"));
      if (oldPaths.length !== newPaths.length || oldPaths.some((action) =>
        before.actionOverrides[action]?.rule !== after.actionOverrides[action]?.rule)) return false;
    }
  }
  const previous = before.actionOverrides[change.action];
  const current = after.actionOverrides[change.action];
  return previous?.rule === current?.rule && previous?.thresholdMicroUsd === current?.thresholdMicroUsd;
}

/**
 * Edits that could not be saved when their profile closed (an unresolved conflict, or a leave-time save that was
 * refused). Reopening that rabbit shows them again as a conflict, so the owner decides; never saved silently.
 * In memory only, capped, oldest dropped first.
 */
const UNSAVED_CAP = 20;
// Per client (one per computer), since rabbit ids are per computer; a client that goes away takes its entries along.
const unsavedByClient = new WeakMap<RabbitsClient, Map<string, RabbitProfileFields>>();
function keepUnsaved(client: RabbitsClient, rabbitId: string, fields: RabbitProfileFields): void {
  const unsaved = unsavedByClient.get(client) ?? new Map<string, RabbitProfileFields>();
  unsavedByClient.set(client, unsaved);
  unsaved.delete(rabbitId);
  unsaved.set(rabbitId, fields);
  while (unsaved.size > UNSAVED_CAP) unsaved.delete(unsaved.keys().next().value!);
}
function takeUnsaved(client: RabbitsClient, rabbitId: string): RabbitProfileFields | undefined {
  const unsaved = unsavedByClient.get(client);
  const fields = unsaved?.get(rabbitId);
  unsaved?.delete(rabbitId);
  return fields;
}

/** Profile data plus optimistic, revision-checked edits for one rabbit (FR-4). */
export function useRabbitProfile(client: RabbitsClient, rabbitId: string) {
  const [state, dispatch] = useReducer(profileEditReducer, initialProfileEdit);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [memories, setMemories] = useState<RabbitMemoryItem[] | null>(null);
  const [events, setEvents] = useState<RabbitLifeEvent[] | null>(null);
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  // Saves and actions run one at a time, each on the newest revision the server returned.
  const queue = useRef<Promise<unknown> | null>(null);
  const revision = useRef<number | null>(null);
  // The newest profile the server returned; queued autonomy changes build on it.
  const saved = useRef<RabbitProfile | null>(null);
  const remember = (profile: RabbitProfile) => { revision.current = profile.revision; saved.current = profile; };
  // The fields the last successful save carried. The server holds them, so a leave-time save never sends them again
  // over a newer value from another window (Codex r6 P1-1, the same rule as the reducer's `saved`).
  const acknowledged = useRef<{ rabbitId: string; fields: Record<string, unknown> } | null>(null);
  // The edit waiting for its debounce, sent at once if the view closes first.
  const waiting = useRef<{ rabbitId: string; patch: NonNullable<ReturnType<typeof pendingPatch>> } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setLoadError(null);
    Promise.all([
      client.profile(rabbitId, controller.signal).then((profile) => {
        if (cancelled) return;
        remember(profile);
        const kept = takeUnsaved(client, rabbitId);
        dispatch(kept ? { type: "restore", fields: kept, current: profile } : { type: "loaded", profile });
      }),
      client.memory.list(rabbitId, controller.signal).then((items) => {
        if (!cancelled) setMemories(items);
      }),
      client.lifeEvents(rabbitId, controller.signal).then((list) => {
        if (!cancelled) setEvents(list);
      }),
    ]).catch((error: unknown) => {
      const message = error instanceof RabbitsClientError && error.code === "not_found" ? "This rabbit was retired or moved." : "The profile couldn't load.";
      if (!cancelled) setLoadError(message);
    });
    return () => { cancelled = true; controller.abort(); };
  }, [client, rabbitId, generation]);

  const pending = pendingPatch(state);
  // Serialized so the effect re-runs on content, not on the object identity rebuilt each render.
  const patchKey = pending ? JSON.stringify(pending) : null;
  useEffect(() => {
    if (!patchKey) return;
    const patch = JSON.parse(patchKey) as NonNullable<typeof pending>;
    waiting.current = { rabbitId, patch };
    const timer = setTimeout(() => {
      waiting.current = null;
      dispatch({ type: "sent" });
      queue.current = (queue.current ?? Promise.resolve()).then(() => client.update(rabbitId, patch).then(
        (result) => {
          remember(result.ok ? result.profile : result.conflict);
          if (!result.ok) conflicted.current = true;
          if (result.ok) {
            const { baseRevision: _base, ...fields } = patch;
            acknowledged.current = { rabbitId, fields };
          }
          dispatch(result.ok ? { type: "saved", profile: result.profile } : { type: "conflict", current: result.conflict });
        },
        (error: unknown) => {
          console.warn("[rabbits] profile save failed", error instanceof RabbitsClientError ? error.code : "UnknownError");
          dispatch({ type: "failed", message: SAFE_ERROR });
        },
      ));
    }, PROFILE_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [client, rabbitId, patchKey]);

  // The newest local edits, including ones made while a save was running.
  const local = useRef<{ rabbitId: string; fields: RabbitProfileFields }>({ rabbitId, fields: {} });
  useEffect(() => { local.current = { rabbitId, fields: state.local }; }, [rabbitId, state.local]);
  // An unresolved conflict (the user has not chosen Use mine or Use theirs) blocks the leave-time save.
  const conflicted = useRef(false);
  useEffect(() => { conflicted.current = state.conflict !== null; }, [state.conflict]);

  // Leaving the profile (Back, sidebar) still saves the newest edits: queued after any running save,
  // on the revision that save returns.
  useEffect(() => () => {
    const last = local.current;
    waiting.current = null;
    if (Object.keys(last.fields).length === 0) return;
    queue.current = (queue.current ?? Promise.resolve()).then(async () => {
      // Checked after any running save settles, so a conflict it reports also stops this save.
      if (revision.current === null || conflicted.current) { keepUnsaved(client, last.rabbitId, last.fields); return; }
      // Only edits made after the running save was sent: what it carried is acknowledged, whatever its readback says.
      const sent = acknowledged.current?.rabbitId === last.rabbitId ? acknowledged.current.fields : {};
      const fresh = Object.fromEntries(Object.entries(last.fields).filter(([key, value]) => !(key in sent && JSON.stringify(sent[key]) === JSON.stringify(value))));
      if (Object.keys(fresh).length === 0) return;
      const result = await client.update(last.rabbitId, { baseRevision: revision.current, ...fresh } as RabbitPatchRequest);
      if (!result.ok) keepUnsaved(client, last.rabbitId, fresh as RabbitProfileFields);
    }).catch((error: unknown) => {
      keepUnsaved(client, last.rabbitId, last.fields);
      console.warn("[rabbits] profile save on leave failed", error instanceof RabbitsClientError ? error.code : "UnknownError");
    });
  }, [client]);

  const edit = useCallback((fields: RabbitProfileFields) => dispatch({ type: "edit", fields }), []);
  const profile = visibleProfile(state);
  const work = useRabbitWorkFields(profile ?? {}, edit);
  /** Queue each action behind profile saves. Autonomy still needs the target rule the owner saw. */
  const apply = useCallback((run: (revision: number) => Promise<RabbitMutation>, targetUnchanged?: (current: RabbitProfile) => boolean) => {
    const step = (queue.current ?? Promise.resolve()).then(async () => {
      if (revision.current === null) return;
      try {
        const base = saved.current;
        if (targetUnchanged && (!base || !targetUnchanged(base))) {
          dispatch({ type: "notice", message: ACTION_CONFLICT });
          return;
        }
        let result = await run(revision.current);
        if (!result.ok && (!targetUnchanged || targetUnchanged(result.conflict))) {
          remember(result.conflict);
          result = await run(result.conflict.revision);
        }
        const profile = result.ok ? result.profile : result.conflict;
        remember(profile);
        dispatch({ type: "loaded", profile });
        if (!result.ok) dispatch({ type: "notice", message: ACTION_CONFLICT });
      } catch (error: unknown) {
        console.warn("[rabbits] profile action failed", error instanceof RabbitsClientError ? error.code : "UnknownError");
        dispatch({ type: "notice", message: "That didn't work. Try again." });
      }
    });
    queue.current = step;
    return step;
  }, []);

  /** Resolves to null when saved, or to safe copy the caller shows while keeping the user's text. */
  const updateMemory = useCallback(async (run: () => Promise<RabbitMemoryItem>): Promise<string | null> => {
    try {
      const item = await run();
      setMemories((current) => current?.map((entry) => entry.itemId === item.itemId ? item : entry)
        .sort((a, b) => Number(b.pinned) - Number(a.pinned)) ?? current);
      return null;
    } catch (error: unknown) {
      const code = error instanceof RabbitsClientError ? error.code : "UnknownError";
      console.warn("[rabbits] memory change failed", code);
      reload();
      return code === "conflict" ? "This memory changed somewhere else. Your text is still here." : "That didn't save. Your text is still here.";
    }
  }, [reload]);

  return {
    profile,
    work,
    saving: state.inFlight !== null,
    held: state.held,
    conflict: state.conflict,
    error: state.error ?? loadError,
    loading: state.server === null && loadError === null,
    memories,
    events,
    edit,
    useMine: () => dispatch({ type: "use_mine" }),
    useTheirs: () => {
      work.reset();
      dispatch({ type: "use_theirs" });
    },
    pause: () => apply((revision) => client.pause(rabbitId, revision)),
    resume: () => apply((revision) => client.resume(rabbitId, revision)),
    setAutonomy: (change: RabbitAutonomyChange) => apply((revision) => {
      const base = saved.current;
      if (!base) return Promise.reject(new RabbitsClientError("unavailable"));
      const overrides = { ...base.actionOverrides };
      if (change.kind === "override") {
        if (change.rule === null) delete overrides[change.action];
        else overrides[change.action] = { rule: change.rule, ...(change.thresholdMicroUsd !== undefined ? { thresholdMicroUsd: change.thresholdMicroUsd } : {}) };
      }
      return client.setAutonomy(rabbitId, { baseRevision: revision, autonomy: change.kind === "level" ? change.autonomy : base.autonomy, overrides });
    }, (current) => profile !== null && autonomyTargetUnchanged(change, profile, current)),
    retry: () => dispatch({ type: "retry" }),
    pinMemory: (item: RabbitMemoryItem) => updateMemory(() => client.memory.pin(rabbitId, item.itemId, item.revision, !item.pinned)),
    editMemory: (item: RabbitMemoryItem, content: string) => updateMemory(() => client.memory.edit(rabbitId, item.itemId, item.revision, content)),
    reload,
  };
}
