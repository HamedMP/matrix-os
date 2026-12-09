"use client";

import type { ReactNode } from "react";
import { productColors } from "@matrix-os/brand/tokens";
import { RabbitGlyph } from "../matrix-agent/RabbitGlyph.js";
import { VoiceWaveform } from "./VoiceWaveform.js";
import { voicePrivacyLine } from "./privacy-line.js";

/**
 * The voice hello kit for Her onboarding (Figma C1 3164:110754, C12 dark 3166:115112):
 * the rabbit, a waveform that follows the output level, Start talking / Type instead,
 * and a privacy line that is true to the pipeline. WS-7 owns the screen around it.
 */
export function VoiceHello({ title = "Hi, I'm Matrix.", body, outputLevel, audioLocality, onStartTalking, onTypeInstead, theme = "light", mascot, starting = false }: {
  title?: string;
  body: ReactNode;
  outputLevel: number;
  audioLocality: "on_device" | "cloud";
  onStartTalking: () => void;
  onTypeInstead: () => void;
  theme?: "light" | "dark";
  /** WS-6's 3D head when available; the flat brand rabbit otherwise. */
  mascot?: ReactNode;
  starting?: boolean;
}) {
  return <section className="matrix-voice-hello" data-theme={theme} aria-labelledby="matrix-voice-hello-title">
    <div className="matrix-voice-hello-bubble">{mascot ?? <RabbitGlyph size={56} />}</div>
    <VoiceWaveform level={outputLevel} tone={theme === "dark" ? productColors.greenLight : productColors.green} />
    <h1 id="matrix-voice-hello-title">{title}</h1>
    <div className="matrix-voice-hello-body">{body}</div>
    <div className="matrix-voice-hello-actions">
      <button type="button" className="matrix-voice-hello-primary" onClick={onStartTalking} disabled={starting}>{starting ? "Starting…" : "Start talking"}</button>
      <button type="button" className="matrix-voice-hello-secondary" onClick={onTypeInstead}>Type instead</button>
    </div>
    <p className="matrix-voice-hello-privacy">{voicePrivacyLine(audioLocality)}</p>
  </section>;
}
