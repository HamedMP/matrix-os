import { useEffect, useState } from "react";
import type { ChatApprovalDiffRef, ReadChatApprovalDiff } from "@matrix-os/client";
import { ChatDiffCard } from "./ChatDiffCard.js";

type LoadedDiff = { reader: ReadChatApprovalDiff; diff: Awaited<ReturnType<ReadChatApprovalDiff>> };

export function ChatApprovalFilePreview({ chatId, runId, approvalId, readApprovalDiff }: ChatApprovalDiffRef & {
  readApprovalDiff: ReadChatApprovalDiff;
}) {
  const [loaded, setLoaded] = useState<LoadedDiff>();
  useEffect(() => {
    const request = new AbortController();
    void readApprovalDiff({ chatId, runId, approvalId }, request.signal).then((diff) => {
      if (!request.signal.aborted) setLoaded({ reader: readApprovalDiff, diff });
    }, () => {
      // The diff is optional. The approval remains actionable when the preview cannot be read.
    });
    return () => request.abort();
  }, [chatId, runId, approvalId, readApprovalDiff]);

  if (loaded?.reader !== readApprovalDiff) return null;
  const { path, hunks, truncated } = loaded.diff;
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "add") additions += 1;
      if (line.kind === "del") deletions += 1;
    }
  }
  return <div className="st-approval-file-preview">
    <ChatDiffCard path={path} hunks={hunks} additions={truncated ? undefined : additions}
      deletions={truncated ? undefined : deletions} />
    {truncated ? <p className="st-diff-note">Some changes are omitted</p> : null}
  </div>;
}
