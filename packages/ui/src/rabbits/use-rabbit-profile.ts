import { useCallback, useEffect, useReducer, useState } from "react";
import type { RabbitLifeEvent, RabbitMemoryItem } from "@matrix-os/contracts/rabbits";
import { RabbitsClientError, type RabbitMutation, type RabbitsClient } from "./rabbits-client.js";
import { initialProfileEdit, pendingPatch, profileEditReducer, visibleProfile, type RabbitProfileFields } from "./profile-edit.js";

export const PROFILE_SAVE_DEBOUNCE_MS = 400;

const SAFE_ERROR = "That didn't save. Your change is still here; try again.";

/** Profile data plus optimistic, revision-checked edits for one rabbit (FR-4). */
export function useRabbitProfile(client: RabbitsClient, rabbitId: string) {
  const [state, dispatch] = useReducer(profileEditReducer, initialProfileEdit);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [memories, setMemories] = useState<RabbitMemoryItem[] | null>(null);
  const [events, setEvents] = useState<RabbitLifeEvent[] | null>(null);
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => setGeneration((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setLoadError(null);
    Promise.all([
      client.profile(rabbitId, controller.signal).then((profile) => {
        if (!cancelled) dispatch({ type: "loaded", profile });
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
    const timer = setTimeout(() => {
      dispatch({ type: "sent" });
      client.update(rabbitId, patch).then(
        (result) => dispatch(result.ok ? { type: "saved", profile: result.profile } : { type: "conflict", current: result.conflict }),
        (error: unknown) => {
          console.warn("[rabbits] profile save failed", error instanceof RabbitsClientError ? error.code : "UnknownError");
          dispatch({ type: "failed", message: SAFE_ERROR });
        },
      );
    }, PROFILE_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [client, rabbitId, patchKey]);

  const edit = useCallback((fields: RabbitProfileFields) => dispatch({ type: "edit", fields }), []);
  const apply = useCallback(async (run: (revision: number) => Promise<RabbitMutation>) => {
    if (!state.server) return;
    try {
      const result = await run(state.server.revision);
      dispatch({ type: "loaded", profile: result.ok ? result.profile : result.conflict });
    } catch (error: unknown) {
      console.warn("[rabbits] profile action failed", error instanceof RabbitsClientError ? error.code : "UnknownError");
      dispatch({ type: "failed", message: "That didn't work. Try again." });
    }
  }, [state.server]);

  const updateMemory = useCallback(async (run: () => Promise<RabbitMemoryItem>) => {
    try {
      const item = await run();
      setMemories((current) => current?.map((entry) => entry.itemId === item.itemId ? item : entry)
        .sort((a, b) => Number(b.pinned) - Number(a.pinned)) ?? current);
    } catch (error: unknown) {
      console.warn("[rabbits] memory change failed", error instanceof RabbitsClientError ? error.code : "UnknownError");
      reload();
    }
  }, [reload]);

  return {
    profile: visibleProfile(state),
    saving: state.inFlight !== null,
    conflict: state.conflict,
    error: state.error ?? loadError,
    loading: state.server === null && loadError === null,
    memories,
    events,
    edit,
    useMine: () => dispatch({ type: "use_mine" }),
    useTheirs: () => dispatch({ type: "use_theirs" }),
    pause: () => apply((revision) => client.pause(rabbitId, revision)),
    resume: () => apply((revision) => client.resume(rabbitId, revision)),
    setAutonomy: (autonomy: NonNullable<ReturnType<typeof visibleProfile>>["autonomy"], overrides?: NonNullable<ReturnType<typeof visibleProfile>>["actionOverrides"]) =>
      apply((revision) => client.setAutonomy(rabbitId, { baseRevision: revision, autonomy, ...(overrides ? { overrides } : {}) })),
    pinMemory: (item: RabbitMemoryItem) => updateMemory(() => client.memory.pin(rabbitId, item.itemId, item.revision, !item.pinned)),
    editMemory: (item: RabbitMemoryItem, content: string) => updateMemory(() => client.memory.edit(rabbitId, item.itemId, item.revision, content)),
    reload,
  };
}
