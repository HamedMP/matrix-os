import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { NotebookPen } from "lucide-react";
import { BRAIN_CAPTURE_TEXT_MAX_BYTES, type BrainCaptureTarget, type BrainDetection } from "@matrix-os/contracts/brain";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { formatShortcut } from "../studio/primitives/primitive-model.js";
import type { BrainClient } from "./brain-client.js";
import { captureTargetLabel, localStamp, type CaptureSubmit } from "./capture-controller.js";
import { BRAIN_CAPTURE_SHORTCUT } from "./capture-request.js";

export const BRAIN_DETECT_DEBOUNCE_MS = 200;
const textEncoder = new TextEncoder();
const DAILY_TARGET = { kind: "daily" } as const;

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
  const [detection, setDetection] = useState<{ client: typeof client; text: string; localDate: string; result: BrainDetection } | null>(null);
  useEffect(() => {
    if (!text) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      client.captures.detect({ text, localDate }).then((result) => {
        if (!cancelled) setDetection({ client, text, localDate, result });
      }, (error: unknown) => {
        // Detection only suggests; the capture still saves to Today.
        if (!cancelled) console.debug("[brain] capture detection unavailable:", error instanceof Error ? error.name : typeof error);
      });
    }, debounceMs);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [client, text, localDate, debounceMs]);
  return detection?.client === client && detection.text === text && detection.localDate === localDate ? detection.result : null;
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
  const [preferredTarget, setTarget] = useState<BrainCaptureTarget>(DAILY_TARGET);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [{ localDate }] = useState(stamp);
  const value = text.trim();
  const overLimit = value.length > BRAIN_CAPTURE_TEXT_MAX_BYTES || textEncoder.encode(value).byteLength > BRAIN_CAPTURE_TEXT_MAX_BYTES;
  const detection = useDetection(client, overLimit ? "" : value, localDate, debounceMs);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const targets = useMemo<BrainCaptureTarget[]>(() => {
    const list: BrainCaptureTarget[] = [DAILY_TARGET];
    const suggested = detection?.suggestedTarget;
    if (suggested && !list.some((target) => sameTarget(target, suggested))) list.push(suggested);
    list.push({ kind: "todo" });
    return list;
  }, [detection]);
  const target = targets.find((entry) => sameTarget(entry, preferredTarget)) ?? DAILY_TARGET;

  const close = () => {
    // Close the native dialog before unmounting it so focus returns to its trigger.
    inputRef.current?.closest("dialog")?.close();
    onClose();
  };

  const cycleTarget = () => {
    setTarget(targets[(targets.indexOf(target) + 1) % targets.length]!);
  };

  const save = (ask: boolean) => {
    if (!value || overLimit) return;
    close();
    onSubmit({ text: value, target, ...stamp() });
    if (ask) onAsk?.(value);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.key === "Tab" && !event.shiftKey && targets.length > 1) { event.preventDefault(); cycleTarget(); return; }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      save(event.metaKey || event.ctrlKey);
    }
  };

  return (
    <Dialog open onClose={close} tone="studio" className="mxb-capture ph-no-capture" aria-label="Capture to Brain"
      overlayStyle={{ margin: "min(19vh, 170px) auto auto" }}>
      <header className="mxb-capture__head">
        <span><NotebookPen size={16} aria-hidden="true" /> Capture to Brain</span>
        <kbd>{formatShortcut(BRAIN_CAPTURE_SHORTCUT)}</kbd>
      </header>
      <textarea
        ref={inputRef} className="mxb-capture__input" value={text} rows={3}
        placeholder="Capture a thought, a task, a name…" aria-label="Capture text" aria-invalid={overLimit || undefined}
        onChange={(event) => {
          const next = event.target.value;
          if (preferredTarget.kind === "note" && next.trim() !== value) setTarget(DAILY_TARGET);
          setText(next);
        }} onKeyDown={onKeyDown}
      />
      {overLimit && <p className="mxb-capture__error" role="alert">Shorten this capture to 8 KB or split it into smaller captures.</p>}
      <Chips target={target} detection={detection} />
      <footer className="mxb-capture__keys">
        <Button tone="studio" variant="ghost" size="sm" disabled={!value || overLimit} onClick={() => save(false)}>
          <kbd aria-hidden="true">{formatShortcut("Enter")}</kbd> Save
        </Button>
        {onAsk && (
          <Button tone="studio" variant="ghost" size="sm" disabled={!value || overLimit} onClick={() => save(true)}>
            <kbd aria-hidden="true">{formatShortcut("Mod+Enter")}</kbd> Save and ask
          </Button>
        )}
        <Button tone="studio" variant="ghost" size="sm" onClick={cycleTarget}><kbd aria-hidden="true">Tab</kbd> Change target</Button>
        <span className="mxb-capture__spacer" />
        <Button tone="studio" variant="ghost" size="sm" onClick={close}><kbd aria-hidden="true">Esc</kbd> Close</Button>
      </footer>
    </Dialog>
  );
}
