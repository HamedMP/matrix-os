import { REQUEST_TIMEOUT_MS } from "./agents-client.js";
import { AgentsInfoTip } from "./AgentsInfoTip.js";
import { WifiOff } from "lucide-react";
import { Button } from "../Button.js";
import { Status } from "../studio/primitives/Status.js";
import { formatAge, inboxComputerUnavailable, inboxLastSeen, type ComputerInboxState } from "./inbox-model.js";
import { border, muted } from "./agent-styles.js";
import { DOT, PILL_STYLE } from "./inbox-presentation.js";
import { useNow } from "./use-agents-inbox.js";

const offlineRabbit = new URL("./offline-rabbit.webp", import.meta.url).href;

export function InboxCoverage({ computers, answered, onRetry, onOpenComputers }: {
  computers: readonly ComputerInboxState[];
  /** Provided for an empty partial inbox. With cached items only the banner is needed. */
  answered?: number;
  onRetry(computerId: string): void;
  onOpenComputers?: () => void;
}) {
  const now = useNow();
  const failed = computers.filter(inboxComputerUnavailable);
  const pending = computers.filter(c => !inboxComputerUnavailable(c) && (c.status === "idle" || c.status === "loading"));
  if (!failed.length && !pending.length) return null;
  const heading = answered === undefined ? null : `Caught up on ${answered} of ${computers.length} computers`;
  const detail = [
    failed.length > 0 && `${failed.map(c => c.name).join(", ")} unreachable`,
    pending.length > 0 && `Waiting for ${pending.map(c => c.name).join(", ")}`,
  ].filter(Boolean).join(" · ");
  const failureReason = failed.map(computer => computer.errorCode === "timeout"
    ? `${computer.name} didn’t answer (${REQUEST_TIMEOUT_MS / 1000}s timeout).`
    : `${computer.name} is unreachable.`).join(" ");
  const retryFailed = () => failed.forEach(c => onRetry(c.computerId));
  return <section aria-label="Activity availability" className={heading ? "flex h-full w-full min-w-0 flex-col gap-3 p-3" : "p-2"}>
    {/* Same notice tokens as every other Studio banner: a calm hairline card, not the needs-you tint. */}
    <div role="status" className="st-notice" data-inline="">
      {failed.length > 0 ? <WifiOff aria-hidden size={14} className="st-notice-icon" /> : <Status status="working" />}<span>{[heading, detail].filter(Boolean).join(" · ")}</span>
      <AgentsInfoTip text="Activity includes the computers that answered. Retry to check the others." />
      {failed.length > 0 && <Button tone="studio" variant="secondary" size="sm" className="ml-auto" onClick={retryFailed}>Retry</Button>}
    </div>
    {heading && <div role="status" data-testid="agents-inbox-partial" className="flex flex-1 flex-col items-center justify-center gap-[18px] px-4 pb-10 pt-14 text-center">
      {failed.length > 0 && <img src={offlineRabbit} alt="" width={96} height={96} />}
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{heading}</h2>
        <p className="text-[13px]" style={muted}>{failureReason || detail}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {failed.length > 0 && <Button tone="studio" size="sm" onClick={retryFailed}>
          {failed.length === 1 ? `Retry ${failed[0]!.name}` : "Retry unavailable computers"}
        </Button>}
        {onOpenComputers && <Button tone="studio" variant="outline" size="sm" onClick={onOpenComputers}>Open computers</Button>}
      </div>
      <ul aria-label="Computers" className="flex flex-wrap justify-center gap-3">
        {computers.map(computer => {
          const down = inboxComputerUnavailable(computer);
          const ready = computer.status === "ready" && !down;
          const state = down ? "Unreachable" : ready ? `${computer.counts?.open ?? 0} open` : "Waiting";
          const lastSeen = down && computer.answeredAt !== null ? inboxLastSeen(computer.answeredAt, now) : null;
          const outageAge = down && !lastSeen && computer.unavailableSince !== undefined
            ? formatAge(new Date(computer.unavailableSince).toISOString(), now) : null;
          return <li key={computer.computerId} className="flex items-center gap-2.5 rounded-[10px] border px-3.5 py-2.5 text-left" style={down ? { ...PILL_STYLE.needs_you, borderColor: DOT.needs_you } : { ...border, background: "var(--studio-surface-raised, var(--card))" }}>
            {ready ? <span role="img" aria-label="Available" className="size-2 rounded-full" style={{ background: DOT.done }} /> : <Status status={down ? "offline" : "working"} />}
            <div><p className="text-xs font-semibold" style={{ color: "var(--studio-text-primary, var(--foreground))" }}>{computer.name}</p>
              <p className="text-[11px]" style={down ? undefined : muted}>{state}
                {ready && computer.latencyMs != null && ` · ${computer.latencyMs} ms`}
                {lastSeen && ` · ${lastSeen}`}
                {outageAge && outageAge !== "now" && ` for ${outageAge}`}
              </p></div>
            {down && <Button tone="studio" variant="ghost" size="sm" aria-label={`Retry ${computer.name} connection`}
              onClick={() => onRetry(computer.computerId)}>Retry</Button>}
          </li>;
        })}
      </ul>
    </div>}
  </section>;
}
