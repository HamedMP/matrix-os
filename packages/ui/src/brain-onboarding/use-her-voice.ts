import { useCallback, useEffect, useState } from "react";
import { useActiveTalkController } from "../voice/use-talk-host.js";
import { useTalk } from "../voice/talk-store.js";
import { talkPhaseLabel } from "../voice/talk-model.js";
import type { OnboardingClient } from "./onboarding-client.js";

const REFRESH_MS = 1_500;

/**
 * Her's voice path (spec O-1/O-2) on the host's one talk controller (WS-14). Available only when the
 * gateway reports Her's interview brief and the host mounted a talk controller; otherwise Her is
 * typed-only and no talk button shows. While talking, the session is refreshed so turns the gateway
 * makes from voice answers (chips, next question) appear.
 */
export function useHerVoice(client: OnboardingClient, refresh: () => Promise<void>) {
  const controller = useActiveTalkController();
  const [briefId, setBriefId] = useState<string | null>(null);
  const phase = useTalk((state) => state.phase);
  const label = useTalk(talkPhaseLabel);
  const open = useTalk((state) => state.open);
  const locality = useTalk((state) => state.audioLocality);
  const caption = useTalk((state) => [...state.captions].reverse().find((entry) => entry.who === "you") ?? null);
  const error = useTalk((state) => state.error);

  useEffect(() => {
    let cancelled = false;
    client.voice().then((voice) => { if (!cancelled) setBriefId(voice.available ? voice.briefId : null); }).catch((caught: unknown) => {
      if (!cancelled) setBriefId(null);
      console.debug("[brain] Her voice unavailable:", caught instanceof Error ? caught.name : typeof caught);
    });
    return () => { cancelled = true; };
  }, [client]);

  const talking = open && phase !== "ended" && phase !== "error" && phase !== "idle";
  useEffect(() => {
    if (!talking) return;
    const timer = setInterval(() => { void refresh(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [talking, refresh]);

  const start = useCallback(async () => {
    if (!controller || !briefId) return;
    await controller.start(undefined, undefined, { interview: { briefId } });
  }, [controller, briefId]);
  const stop = useCallback(async () => { await controller?.stop(); }, [controller]);
  useEffect(() => () => { if (talking) void controller?.stop(); }, [controller, talking]);

  return {
    available: Boolean(controller && briefId),
    talking, phase, label, locality, error,
    caption: caption ? { text: caption.text, provisional: caption.provisional } : null,
    start, stop,
  };
}
