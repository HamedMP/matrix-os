import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Mic, MicOff, MousePointerClick, Square, X } from "lucide-react";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { LIVE_CONTROL_REVIEW_COPY, type LiveControlEntry, type LiveControlReview } from "./state.js";
import type { LiveControlController } from "./use-live-control.js";

export interface LiveControlBarProps {
  controller: LiveControlController;
  /** The host's layer for this bar; the bar never picks its own. */
  zIndex: number;
  /** Shown next to the launcher, for example "⌘⇧Space". */
  shortcutHint?: string;
  /** Bump `seq` to open or close the bar from outside, for a shortcut. */
  toggle?: { seq: number; voice: boolean };
  /** Shown beside the launcher, for a host that lets the owner choose what to drive. */
  launcherExtra?: ReactNode;
  /** What this session drives when it is not the Matrix Browser, for example "Notes". */
  screenLabel?: string;
}

const PHASE_LABEL = { connecting: "Connecting…", idle: "Ready", acting: "Working…", reviewing: "Waiting for you", paused: "You're in control", ended: "Ended" } as const;
const ESC_WINDOW_MS = 1000;

/** Opens or closes the bar when the host bumps `toggle.seq`. */
function useExternalToggle(controller: LiveControlController, toggle: LiveControlBarProps["toggle"]) {
  const seenRef = useRef(toggle?.seq);
  useEffect(() => {
    if (!toggle || toggle.seq === seenRef.current) return;
    seenRef.current = toggle.seq;
    if (controller.state.status === "off" || controller.state.status === "ended") void controller.start({ voice: toggle.voice });
    else controller.end();
  });
}

/** Esc twice within a second stops the current action. Once does nothing, so a stray Esc is harmless. */
function useEscapeTwice(active: boolean, stop: () => void) {
  const lastRef = useRef(0);
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const now = Date.now();
      if (now - lastRef.current <= ESC_WINDOW_MS) { lastRef.current = 0; stop(); }
      else lastRef.current = now;
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
}

function LiveControlLauncher({ onStart, shortcutHint }: { onStart(): void; shortcutHint?: string }) {
  return (
    <button type="button" className="mlc-launcher" onClick={onStart} aria-label="Start Live Control">
      <MousePointerClick size={15} aria-hidden="true" />
      <span>Live Control</span>
      {shortcutHint ? <kbd className="mlc-kbd">{shortcutHint}</kbd> : null}
    </button>
  );
}

function LiveControlHeader({ controller, live }: { controller: LiveControlController; live: boolean }) {
  const phase = controller.state.phase ?? "connecting";
  return (
    <header className="mlc-header">
      <span className="mlc-dot" data-phase={phase} aria-hidden="true" />
      <span className="mlc-status" role="status">{PHASE_LABEL[phase]}</span>
      {live && controller.micSupported ? (
        <Button variant="ghost" size="icon" aria-pressed={controller.micOn} aria-label={controller.micOn ? "Mute microphone" : "Talk to Matrix"}
          onClick={controller.toggleMic} className="mlc-icon-button" data-on={controller.micOn}>
          {controller.micOn ? <Mic size={16} aria-hidden="true" /> : <MicOff size={16} aria-hidden="true" />}
        </Button>
      ) : null}
      <Button variant="ghost" size="icon" aria-label="End Live Control" onClick={controller.end} className="mlc-icon-button">
        <X size={16} aria-hidden="true" />
      </Button>
    </header>
  );
}

function LiveControlFeed({ entries, empty, scrollKey }: { entries: LiveControlEntry[]; empty: string | null; scrollKey: string }) {
  const feedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const feed = feedRef.current;
    if (feed) feed.scrollTop = feed.scrollHeight;
  }, [scrollKey]);
  return (
    <div className="mlc-feed" ref={feedRef} aria-live="polite">
      {entries.length === 0 && empty ? <p className="mlc-empty">{empty}</p>
        : entries.map((entry) => <p key={entry.id} className="mlc-entry" data-kind={entry.kind}>{entry.text}</p>)}
    </div>
  );
}

/** An inline card, not a modal: the rest of the bar and the screen stay usable while it waits. */
function LiveControlReviewCard({ review, onAnswer }: { review: LiveControlReview; onAnswer(allow: boolean): void }) {
  return (
    <div className="mlc-review" role="group" aria-label="Matrix needs your OK">
      <p className="mlc-review-text" role="alert">
        Matrix is about to {LIVE_CONTROL_REVIEW_COPY[review.action]}
        {review.elementName ? <> (<strong>{review.elementName}</strong>)</> : null}. Go ahead?
      </p>
      <div className="mlc-review-actions">
        <Button variant="secondary" size="sm" onClick={() => onAnswer(false)}>Not now</Button>
        <Button variant="primary" size="sm" onClick={() => onAnswer(true)}>Allow</Button>
      </div>
    </div>
  );
}

function LiveControlComposer({ controller, live, acting }: { controller: LiveControlController; live: boolean; acting: boolean }) {
  const [draft, setDraft] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    if (controller.sendText(draft)) setDraft("");
  }
  return (
    <form className="mlc-footer" onSubmit={submit}>
      <Input className="mlc-input" value={draft} onChange={(event) => setDraft(event.target.value)} disabled={!live} maxLength={2000}
        placeholder="Tell Matrix what to do" aria-label="Tell Matrix what to do" autoComplete="off" />
      {acting ? (
        <Button variant="destructive" size="sm" onClick={controller.stop} aria-label="Stop">
          <Square size={13} aria-hidden="true" /> Stop
        </Button>
      ) : (
        <Button variant="primary" size="sm" type="submit" disabled={!live || !draft.trim()}>Send</Button>
      )}
    </form>
  );
}

function LiveControlListening({ controller }: { controller: LiveControlController }) {
  return (
    <>
      {controller.micOn ? (
        <div className="mlc-listening" aria-hidden="true">
          <span className="mlc-level" style={{ transform: `scaleX(${Math.max(0.04, controller.micLevel)})` }} />
        </div>
      ) : null}
      {controller.micError ? <p className="mlc-note" role="alert">The microphone is not available. You can still type.</p> : null}
    </>
  );
}

/**
 * The Live Control bar: one design for Web Desktop, Web Canvas and Electron
 * Desktop. It shows what was said and done, asks before anything that cannot be
 * undone, and always offers Stop. Hosts supply only the layer and the shortcut.
 */
export function LiveControlBar({ controller, zIndex, shortcutHint, toggle, launcherExtra, screenLabel }: LiveControlBarProps) {
  const { state } = controller;
  const live = state.status === "live";
  useExternalToggle(controller, toggle);
  useEscapeTwice(live, controller.stop);

  if (state.status === "off") {
    return (
      <div className="mlc-root" style={{ zIndex }}>
        <div className="mlc-launch-row">
          <LiveControlLauncher onStart={() => { void controller.start(); }} shortcutHint={shortcutHint} />
          {launcherExtra}
        </div>
      </div>
    );
  }
  const ended = state.status === "ended";
  const liveHint = screenLabel ? `Say or type what you want done in ${screenLabel}.` : "Say or type what you want done. Try “open the browser and search for flights to Lisbon”.";
  const empty = ended ? null : live ? liveHint : "Connecting to your computer…";
  return (
    <div className="mlc-root" style={{ zIndex }}>
      <section className="mlc-panel" aria-label="Live Control" data-phase={state.phase ?? "connecting"}>
        <LiveControlHeader controller={controller} live={live} />
        {screenLabel ? <p className="mlc-screen">Controlling <strong>{screenLabel}</strong> on this Mac</p> : null}
        <LiveControlListening controller={controller} />
        <LiveControlFeed entries={state.entries} empty={empty} scrollKey={`${state.entries[state.entries.length - 1]?.id ?? 0}:${state.review?.reviewId ?? ""}`} />
        {state.review ? <LiveControlReviewCard review={state.review} onAnswer={controller.answerReview} /> : null}
        {ended ? (
          <div className="mlc-footer">
            <Button variant="primary" size="sm" onClick={() => { void controller.start(); }}>Start again</Button>
          </div>
        ) : <LiveControlComposer controller={controller} live={live} acting={state.phase === "acting" || state.phase === "reviewing"} />}
        {live ? <p className="mlc-hint">Press Esc twice to stop.</p> : null}
      </section>
    </div>
  );
}
