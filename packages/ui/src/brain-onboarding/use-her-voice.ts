import { useCallback, useEffect, useRef, useState } from "react";
import { useActiveTalkController } from "../voice/use-talk-host.js";
import { talkStore, useTalk } from "../voice/talk-store.js";
import { talkPhaseLabel } from "../voice/talk-model.js";
import type { OnboardingClient } from "./onboarding-client.js";

const REFRESH_MS = 1_500;

/**
 * Her's voice path (spec O-1/O-2) on the host's one talk controller (WS-14). Available only when the
 * gateway reports Her's interview brief and the host mounted a talk controller; otherwise Her is
 * typed-only and no talk button shows. While talking, the session is refreshed so turns the gateway
 * makes from voice answers (chips, next question) appear.
 */
export function useHerVoice(client: Pick<OnboardingClient, "voice">, refresh: () => Promise<void>) {
  const controller = useActiveTalkController();
  const [briefId, setBriefId] = useState<string | null>(null);
  const [interviewOwner] = useState(() => Symbol("Her interview"));
  const lifetime = useRef<AbortController | null>(null);
  const open = useTalk((state) => state.open);
  const owned = useTalk((state) => state.interviewOwner === interviewOwner);
  const phase = useTalk((state) => state.interviewOwner === interviewOwner ? state.phase : "idle");
  const label = useTalk((state) => state.interviewOwner === interviewOwner ? talkPhaseLabel(state) : "");
  const locality = useTalk((state) => state.interviewOwner === interviewOwner ? state.audioLocality : null);
  const caption = useTalk((state) => state.interviewOwner === interviewOwner
    ? [...state.captions].reverse().find((entry) => entry.who === "you") ?? null : null);
  const error = useTalk((state) => state.interviewOwner === interviewOwner ? state.error : null);

  useEffect(() => {
    let cancelled = false;
    client.voice().then((voice) => { if (!cancelled) setBriefId(voice.available ? voice.briefId : null); }).catch((caught: unknown) => {
      if (!cancelled) setBriefId(null);
      console.debug("[brain] Her voice unavailable:", caught instanceof Error ? caught.name : typeof caught);
    });
    return () => { cancelled = true; };
  }, [client]);

  const talking = owned && open && phase !== "ended" && phase !== "error" && phase !== "idle";
  useEffect(() => {
    if (!talking) return;
    const timer = setInterval(() => { void refresh(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [talking, refresh]);

  const stop = useCallback(async () => {
    if (talkStore.getState().interviewOwner === interviewOwner) await controller?.stop();
  }, [controller, interviewOwner]);
  useEffect(() => {
    const active = new AbortController();
    lifetime.current = active;
    return () => { active.abort(); void stop(); };
  }, [client, stop]);

  const start = useCallback(async () => {
    const active = lifetime.current?.signal;
    if (!controller || !briefId || !active || active.aborted) return;
    const current = talkStore.getState();
    if (current.open) {
      if (current.interviewOwner !== interviewOwner || (current.phase !== "ended" && current.phase !== "error")) return;
      await stop();
    }
    if (active.aborted || talkStore.getState().open) return;
    await controller.start(undefined, undefined, { interview: { briefId, rendererOwner: interviewOwner } });
  }, [controller, briefId, interviewOwner, stop]);

  return {
    available: Boolean(controller && briefId && (!open || owned)),
    talking, phase, label, locality, error,
    caption: caption ? { text: caption.text, provisional: caption.provisional } : null,
    start, stop,
  };
}
