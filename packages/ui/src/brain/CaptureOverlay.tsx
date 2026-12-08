import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { formatShortcut } from "../studio/primitives/primitive-model.js";
import type { BrainCaptureTarget, BrainDetection } from "@matrix-os/contracts/brain";
import type { BrainClient } from "./brain-client.js";
import { captureTargetLabel, localStamp, type CaptureSubmit } from "./capture-controller.js";

export const BRAIN_DETECT_DEBOUNCE_MS = 200;

export interface CaptureOverlayProps {
  client: Pick<BrainClient, "captures">;
  onSubmit(capture: CaptureSubmit): void;
  onClose(): void;
  /** ⌘⏎: save, then ask about the same text. */
  onAsk?(text: string): void;
  /** Tests pin the clock. */
  stamp?: () => { localDate: string; localTime: string };
  debounceMs?: number;
}

function sameTarget(a: BrainCaptureTarget, b: BrainCaptureTarget): boolean {
  if (a.kind === "note" || b.kind === "note") return a.kind === "note" && b.kind === "note" && a.path === b.path;
  return a.kind === b.kind;
}

/** Live, model-free detection of people, tags and dates while typing. */
function useDetection(client: Pick<BrainClient, "captures">, text: string, localDate: string, debounceMs: number): BrainDetection | null {
  const [detection, setDetection] = useState<BrainDetection | null>(null);
  useEffect(() => {
    const trimmed = text.trim();
    if (!trimmed) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      client.captures.detect({ text: trimmed, localDate }).then((next) => {
        if (!cancelled) setDetection(next);
      }, (error: unknown) => {
        // Detection only suggests; the capture still saves to Today.
        if (!cancelled) console.debug("[brain] capture detection unavailable:", error instanceof Error ? error.name : typeof error);
      });
    }, debounceMs);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [client, text, localDate, debounceMs]);
  return text.trim() ? detection : null;
}

function Chips({ target, detection }: { target: BrainCaptureTarget; detection: BrainDetection | null }) {
  return (
    <div className="mxb-capture__chips" aria-label="Capture details">
      <span className="mxb-capture__label">Saving to</span>
      <span className="mxb-chip mxb-chip--target" data-testid="capture-target">{captureTargetLabel(target)}</span>
      {detection?.tags.map((tag) => <span key={`t-${tag}`} className="mxb-chip">#{tag}</span>)}
      {detection?.people.map((person) => <span key={`p-${person}`} className="mxb-chip mxb-chip--person">{person}</span>)}
      {detection?.dates.map((date) => <span key={`d-${date.text}`} className="mxb-chip mxb-chip--date" title={date.date}>{date.text} · {date.date}</span>)}
    </div>
  );
}

/**
 * Quick capture (⌘⇧C in the app; A4). ⏎ saves and closes at once, ⌘⏎ saves and opens Ask, Tab
 * switches between Today and the suggested note, Esc closes. Voice arrives with WS-14.
 */
export function CaptureOverlay({ client, onSubmit, onClose, onAsk, stamp = localStamp, debounceMs = BRAIN_DETECT_DEBOUNCE_MS }: CaptureOverlayProps) {
  const [text, setText] = useState("");
  const [targetIndex, setTargetIndex] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [{ localDate }] = useState(stamp);
  const detection = useDetection(client, text, localDate, debounceMs);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const targets = useMemo<BrainCaptureTarget[]>(() => {
    const list: BrainCaptureTarget[] = [{ kind: "daily" }];
    const suggested = detection?.suggestedTarget;
    if (suggested && !list.some((target) => sameTarget(target, suggested))) list.push(suggested);
    list.push({ kind: "todo" });
    return list;
  }, [detection]);
  const target = targets[targetIndex % targets.length]!;

  const save = (ask: boolean) => {
    const value = text.trim();
    if (!value) return;
    onClose();
    onSubmit({ text: value, target, ...stamp() });
    if (ask) onAsk?.(value);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
    if (event.key === "Tab" && !event.shiftKey && targets.length > 1) { event.preventDefault(); setTargetIndex((index) => index + 1); return; }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      save(event.metaKey || event.ctrlKey);
    }
  };

  return (
    <div className="mxb-capture-scrim" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="mxb-capture" role="dialog" aria-modal="true" aria-label="Capture to Brain">
        <textarea
          ref={inputRef} className="mxb-capture__input" value={text} rows={3} maxLength={8000}
          placeholder="Capture a thought, a task, a name…" aria-label="Capture text"
          onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown}
        />
        <Chips target={target} detection={detection} />
        <footer className="mxb-capture__keys">
          <span><kbd>{formatShortcut("Enter")}</kbd> Save</span>
          {onAsk && <span><kbd>{formatShortcut("Mod+Enter")}</kbd> Save and ask</span>}
          {targets.length > 1 && <span><kbd>Tab</kbd> Today, a note or Todo</span>}
          <span className="mxb-capture__spacer" />
          <span><kbd>Esc</kbd> Close</span>
        </footer>
      </div>
    </div>
  );
}
