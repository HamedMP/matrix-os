import { useEffect, useState } from "react";
import { Mic } from "lucide-react";
import { discoveryErrorMessage, type VoiceOpen } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError } from "../client/discovery-client.js";
import type { RespondentTransport } from "./transport.js";
import { useDiscoveryVoiceSurface } from "./voice-surface.js";

const REFRESH_MS = 2_000;

/** A4 "Answer by voice": opens a voice turn for this session; answers land server-side, so the transcript refreshes while it is open. */
export function VoiceAnswer({ sessionId, voice, disabled, onRefresh }: { sessionId: string; voice: NonNullable<RespondentTransport["voice"]>; disabled: boolean; onRefresh: () => void }) {
  const Surface = useDiscoveryVoiceSurface();
  const [open, setOpen] = useState<VoiceOpen | null>(null);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const timer = setInterval(onRefresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [open, onRefresh]);

  if (!Surface) return null;
  const start = async () => {
    setStarting(true);
    setMessage(null);
    try {
      setOpen(await voice.open(sessionId));
    } catch (cause: unknown) {
      setMessage(cause instanceof DiscoveryClientError ? cause.message : discoveryErrorMessage("voice_unavailable"));
    } finally {
      setStarting(false);
    }
  };
  const connected = async () => {
    if (!open) return;
    try {
      await voice.ready(sessionId, open.voiceSessionId);
    } catch (cause: unknown) {
      setMessage(cause instanceof DiscoveryClientError ? cause.message : discoveryErrorMessage("voice_unavailable"));
    }
  };
  const close = (reason: "stopped" | "ended" | "failed") => {
    setOpen(null);
    if (reason === "failed") setMessage(discoveryErrorMessage("voice_unavailable"));
    onRefresh();
  };

  return (
    <div className="mdisc-voice-answer">
      {open
        ? <Surface open={open} onConnected={() => void connected()} onClose={close} />
        : <button type="button" className="mdisc-button" disabled={disabled || starting} onClick={() => void start()}><Mic size={14} aria-hidden="true" /> Answer by voice</button>}
      {message ? <p className="mdisc-muted" role="status">{message}</p> : null}
    </div>
  );
}
