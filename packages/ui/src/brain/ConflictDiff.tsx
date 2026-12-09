import { useMemo } from "react";
import { lineDiff } from "./line-diff.js";

/** Mine against theirs, line by line. Lines only in mine are marked "−", only in theirs "+". */
export function ConflictDiff({ mine, theirs }: { mine: string; theirs: string }) {
  const diff = useMemo(() => lineDiff(mine, theirs), [mine, theirs]);
  return (
    <div className="mxb-diff" role="region" aria-label="Differences between your text and theirs">
      <p className="mxb-diff__legend"><span className="mxb-diff__remove">− only in yours</span> <span className="mxb-diff__add">+ only in theirs</span></p>
      <pre className="mxb-diff__body">
        {diff.lines.map((line, index) => (
          <span key={index} className={`mxb-diff__line mxb-diff__line--${line.kind}`}>
            {line.kind === "add" ? "+ " : line.kind === "remove" ? "− " : "  "}{line.text}{"\n"}
          </span>
        ))}
      </pre>
      {diff.truncated && <p className="mxb-diff__legend">Only the first 2,000 lines are compared.</p>}
    </div>
  );
}
