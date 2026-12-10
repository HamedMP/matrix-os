import { useState } from "react";
import { FileDiff, SquareArrowOutUpRight } from "lucide-react";
import type { SourceControlDiffLine, SourceControlHunk } from "../source-control/source-control-port.js";
import "./chat-diff-card.css";

const VISIBLE_LINES = 12;
const SIGN = { context: " ", add: "+", del: "-" } as const;

/** Project-relative display path: never an absolute path (the home directory is the owner's, not the reader's). */
export function chatDiffDisplayPath(path: string): string {
  if (!path.startsWith("/")) return path;
  const project = path.match(/\/projects\/[^/]+\/(.+)$/);
  if (project?.[1]) return project[1];
  return path.split("/").filter(Boolean).slice(-2).join("/");
}

export interface ChatDiffCardProps {
  path: string;
  additions?: number;
  deletions?: number;
  hunks?: SourceControlHunk[];
  /** Data arrives after the row renders and can fail. */
  state?: "ready" | "loading" | "unavailable";
  onOpen?: () => void;
}

function DiffLine({ line }: { line: SourceControlDiffLine }) {
  return (
    <div className="st-diff-line" data-kind={line.kind}>
      <span className="st-diff-num" aria-hidden>{(line.kind === "del" ? line.oldLine : line.newLine) ?? ""}</span>
      <span className="st-diff-sign" aria-hidden>{SIGN[line.kind]}</span>
      <span className="st-diff-code">{line.text}</span>
    </div>
  );
}

/**
 * Figma 4.2 / 3b.4 Studio/Diff card (`3064:23223`): the working-tree diff of one file an agent changed. Presentational;
 * the host loads the hunks from source control and passes `state` while they load or when they can't be read.
 */
export function ChatDiffCard({ path, additions, deletions, hunks = [], state = "ready", onOpen }: ChatDiffCardProps) {
  const [expanded, setExpanded] = useState(false);
  const display = chatDiffDisplayPath(path);
  const total = hunks.reduce((count, hunk) => count + hunk.lines.length, 0);
  let budget = expanded ? Number.POSITIVE_INFINITY : VISIBLE_LINES;
  const shown = hunks.flatMap((hunk, index) => {
    if (budget <= 0) return [];
    const lines = hunk.lines.slice(0, budget);
    budget -= lines.length;
    return [{ key: `${index}:${hunk.header}`, gap: index > 0, lines }];
  });
  const hidden = total - shown.reduce((count, hunk) => count + hunk.lines.length, 0);

  return (
    <div role="group" aria-label={`Changes to ${display}`} className="st-diff" data-state={state}>
      <div className="st-diff-head">
        <FileDiff className="st-diff-icon" aria-hidden strokeWidth={1.75} />
        <span className="st-diff-path" title={display}>{display}</span>
        {state === "ready" && additions !== undefined ? <span className="st-diff-add">+{additions}</span> : null}
        {state === "ready" && deletions !== undefined ? <span className="st-diff-del">−{deletions}</span> : null}
        {onOpen ? (
          <button type="button" className="st-diff-open" aria-label={`Open ${display}`} title="Open file" onClick={onOpen}>
            <SquareArrowOutUpRight aria-hidden strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
      {state === "loading" ? <p role="status" className="st-diff-note">Loading diff…</p> : null}
      {state === "unavailable" ? <p className="st-diff-note">Diff not available</p> : null}
      {state === "ready" && shown.length > 0 ? (
        <div className="st-diff-body">
          {shown.map((hunk) => (
            <div key={hunk.key} className="st-diff-hunk" data-gap={hunk.gap ? "true" : undefined}>
              {hunk.lines.map((line, index) => <DiffLine key={index} line={line} />)}
            </div>
          ))}
          {hidden > 0 ? (
            <button type="button" className="st-diff-more" onClick={() => setExpanded(true)}>
              {`Show ${hidden} more ${hidden === 1 ? "line" : "lines"}`}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
