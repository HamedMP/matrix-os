import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { displayUrl } from "./format.js";
import { handoffNoun } from "./run-copy.js";

function liveMode(run: BrowserRun): "agent" | "owner" | "hidden" | "still" {
  if (run.state === "handoff") return "hidden";
  if (run.state === "owner_control") return "owner";
  return run.state === "browsing" ? "agent" : "still";
}

/** Shown until WS-9's view socket sends frames, so a placeholder never reads as the live page. */
export const LIVE_VIEW_UNAVAILABLE = "Live view unavailable";

export interface LivePreviewProps {
  run: BrowserRun;
  /** The latest screencast frame (object URL from the view socket). Without one, the view says it is unavailable. */
  frameUrl?: string | null;
}

function Placeholder({ active }: { active: boolean }) {
  return (
    <>
      <div className="bu-tiles" aria-hidden>
        <span className="bu-tile" />
        <span className="bu-tile" data-active={active ? "true" : undefined} />
        <span className="bu-tile" />
      </div>
      <span className="bu-live-unavailable">{LIVE_VIEW_UNAVAILABLE}</span>
    </>
  );
}

/**
 * Card live view (Figma `Browser/Run card` › Live view): the page URL and a 2 fps preview. While the agent
 * acts, the element it is on is outlined (dashed); a hand-off dims the page because it is hidden from the agent.
 * Masked from session replay: it carries URLs and page images.
 */
export function LivePreview({ run, frameUrl }: LivePreviewProps) {
  const mode = liveMode(run);
  return (
    <div className="bu-live ph-no-capture" data-mode={mode} data-testid="browser-live-view" role="img"
      aria-label={frameUrl ? "Live view" : LIVE_VIEW_UNAVAILABLE}>
      <span className="bu-url">{displayUrl(run.url) ?? "about:blank"}</span>
      {frameUrl ? <img className="bu-frame" src={frameUrl} alt="" /> : <Placeholder active={mode === "agent"} />}
    </div>
  );
}

const HANDOFF_ASK: Record<string, string> = { "2FA": "Enter 2FA code", CAPTCHA: "Solve the CAPTCHA", "Sign-in": "Sign in" };

export interface LivePageProps extends LivePreviewProps {
  /** The current step's target, shown as "codex clicks “Select”" while the agent acts. */
  cursorLabel?: string | null;
}

/** The larger page view in the right panel (84.1) and Needs you (84.13). Masked from session replay. */
export function LivePage({ run, frameUrl, cursorLabel }: LivePageProps) {
  const mode = liveMode(run);
  const noun = handoffNoun(run.approval);
  return (
    <div className="bu-page ph-no-capture" data-mode={mode === "hidden" ? undefined : mode} data-testid="browser-live-page" role="img"
      aria-label={frameUrl ? `Live view of ${displayUrl(run.url) ?? "the page"}` : LIVE_VIEW_UNAVAILABLE}>
      {frameUrl ? <img className="bu-frame" src={frameUrl} alt="" /> : <Placeholder active={mode === "agent"} />}
      {mode === "agent" && cursorLabel ? <span className="bu-cursor">{cursorLabel}</span> : null}
      {mode === "hidden" ? (
        <div className="bu-handoff-pop" role="status">
          <strong>{HANDOFF_ASK[noun] ?? "Enter the code"}</strong>
          <span className="bu-caption">Agent paused · hidden page · holds 5 min.</span>
        </div>
      ) : null}
    </div>
  );
}
