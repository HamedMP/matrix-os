export function chatInputPlaceholder({ transcribing, recording, connected, unavailable }: {
  transcribing: boolean; recording: boolean; connected: boolean; unavailable?: string;
}) {
  if (transcribing) return "Transcribing...";
  if (recording) return "Listening...";
  return connected ? "Ask anything..." : unavailable ?? "Connecting...";
}

/** Figma 5.12: while a run is active, the Studio composer queues what it sends. */
export const STUDIO_QUEUE_PLACEHOLDER = "Queue a follow-up…";

/** `queueWhileBusy`: the composer queues behind an active run (Studio, Figma 5.12), so busy no longer refuses text. */
export function canSendChatInput(input: { connected: boolean; sending: boolean; busy: boolean; references: number; text: string; attachments: number; queueWhileBusy?: boolean }) {
  return input.connected && !input.sending && (!input.busy || input.references > 0 || Boolean(input.queueWhileBusy))
    && Boolean(input.text.trim() || input.references || input.attachments);
}
