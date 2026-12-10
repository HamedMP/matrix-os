import { Loader2 } from "lucide-react";
import { Pill } from "../studio/primitives/Pill.js";
import type { PillTone } from "../studio/primitives/primitive-model.js";

const TONES: Readonly<Record<string, PillTone>> = {
  ready: "done",
  shared: "info",
  "sign in": "needs-you", "needs sign-in": "needs-you", "not connected": "needs-you",
  checking: "working", "checking installation": "working", discovering: "working",
  "not installed": "failed", "install failed": "failed",
};

/** One status vocabulary for Figma 93.6 (routes) and 93.7 (catalog); working states show a spinner. */
export function HarnessStatusPill({ status }: { status: string }) {
  const tone = TONES[status.toLowerCase()] ?? "neutral";
  return (
    <Pill tone={tone}>
      {tone === "working" ? <Loader2 className="matrix-ap-catalog__spinner" aria-hidden size={11} strokeWidth={2} /> : null}
      {status}
    </Pill>
  );
}
