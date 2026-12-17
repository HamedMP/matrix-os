import { GUARDIAN_TIPS_COPY, isGuardianTipMessageId, useGuardianStopTips, type GuardianTipsClient } from "@matrix-os/ui/guardian-tips";
import { Button } from "../../design/primitives";

/** "Stop these tips" under a Guardian tip in Electron Desktop chat. Renders nothing for other messages. */
export function GuardianStopTips({ messageId, client }: { messageId: string; client: GuardianTipsClient | undefined }) {
  if (!client || !isGuardianTipMessageId(messageId)) return null;
  return <StopTips client={client} />;
}

function StopTips({ client }: { client: GuardianTipsClient }) {
  const { state, stop } = useGuardianStopTips(client);
  if (state === "stopped") {
    return <p role="status" className="mt-2 text-xs" style={{ color: "var(--text-secondary)" }}>{GUARDIAN_TIPS_COPY.stopped}</p>;
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Button disabled={state === "pending"} onClick={stop}>{GUARDIAN_TIPS_COPY.stop}</Button>
      {state === "failed" ? <p role="alert" className="text-xs" style={{ color: "var(--danger-text)" }}>{GUARDIAN_TIPS_COPY.stopFailed}</p> : null}
    </div>
  );
}
