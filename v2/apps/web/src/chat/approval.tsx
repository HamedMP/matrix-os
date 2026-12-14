import { ChatError } from "@mos/client/chat";
import type { Approval, HarnessKind } from "@mos/contracts";
import { ApprovalCard } from "@mos/ui/components/approval-card";
import { harnessNames } from "@mos/ui/components/harness-icon";
import { toast } from "@mos/ui/lib/toast";
import { useState } from "react";

import { chats } from "./live";
import { approvalQuestion } from "./tool-label";

export const PendingApproval = ({ approval, harness }: { approval: Approval; harness: HarnessKind }) => {
  const [busy, setBusy] = useState(false);
  const answer = async (decision: "approve" | "deny") => {
    if (busy) return;
    setBusy(true);
    try {
      await chats.answerRequest({ sessionId: approval.sessionId, requestId: approval.requestId, decision });
    } catch (error) {
      if (!(error instanceof ChatError)) throw error;
      toast({ title: "Could not send your answer", body: error.message, tone: "failed" });
      setBusy(false);
    }
  };
  return (
    <ApprovalCard
      asker={harnessNames[harness]}
      when="now"
      question={approvalQuestion(approval.command)}
      command={approval.command}
      busy={busy}
      onApprove={() => void answer("approve")}
      onDeny={() => void answer("deny")}
    />
  );
};
