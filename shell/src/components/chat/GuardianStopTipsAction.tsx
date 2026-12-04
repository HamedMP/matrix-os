"use client";
import { useMemo } from "react";
import { GUARDIAN_TIPS_COPY, isGuardianTipMessageId, useGuardianStopTips } from "@matrix-os/ui/guardian-tips";
import { Button } from "@/components/ui/button";
import { getGatewayUrl } from "@/lib/gateway";
import { createShellGuardianTipsClient } from "@/lib/guardian-tips-client";

/** "Stop these tips" under a Guardian tip in Web Desktop, Web Canvas and Web Mobile chat. Renders nothing for other messages. */
export function GuardianStopTipsAction({ messageId }: { messageId: string }) {
  if (!isGuardianTipMessageId(messageId)) return null;
  return <StopTips />;
}

function StopTips() {
  const base = getGatewayUrl();
  const client = useMemo(() => createShellGuardianTipsClient(base), [base]);
  const { state, stop } = useGuardianStopTips(client);
  if (state === "stopped") return <p role="status" className="mt-2 text-xs text-muted-foreground">{GUARDIAN_TIPS_COPY.stopped}</p>;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="xs" disabled={state === "pending"} onClick={stop}>
        {GUARDIAN_TIPS_COPY.stop}
      </Button>
      {state === "failed" ? <p role="alert" className="text-xs text-destructive">{GUARDIAN_TIPS_COPY.stopFailed}</p> : null}
    </div>
  );
}
