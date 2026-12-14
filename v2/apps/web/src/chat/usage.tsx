import type { ChatState } from "@mos/client/chat";
import { Tooltip } from "@mos/ui/components/tooltip";
import { Gauge } from "lucide-react";

import { formatDuration } from "./timeline";

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();

export const usageOf = (state: ChatState, now: number) => {
  let input = 0;
  let output = 0;
  let cached = 0;
  let reasoning = 0;
  let ms = 0;
  let measured = false;
  for (const turn of state.turns) {
    const end = turn.endedAt ? Date.parse(turn.endedAt) : now;
    ms += Math.max(0, end - Date.parse(turn.startedAt));
    const usage = turn.usage;
    if (!usage || usage.usageStatus === "unavailable") continue;
    measured = true;
    input += usage.inputTokens ?? 0;
    output += usage.outputTokens ?? 0;
    cached += usage.cachedInputTokens ?? 0;
    reasoning += usage.reasoningTokens ?? 0;
  }
  return { input, output, cached, reasoning, ms, measured };
};

export const UsageReadout = ({ state }: { state: ChatState }) => {
  if (state.turns.length === 0) return null;
  const usage = usageOf(state, Date.parse(state.turns.at(-1)?.endedAt ?? state.turns.at(-1)?.startedAt ?? "0"));
  const total = usage.input + usage.output;
  const detail = usage.measured
    ? `${full.format(usage.input)} in · ${full.format(usage.output)} out · ${full.format(usage.cached)} cached${
        usage.reasoning ? ` · ${full.format(usage.reasoning)} reasoning` : ""
      } · ${formatDuration(usage.ms)} working`
    : `${formatDuration(usage.ms)} working · the harness did not report tokens`;
  return (
    <Tooltip label={detail}>
      <span
        tabIndex={0}
        aria-label={`Usage: ${detail}`}
        className="flex h-6 shrink-0 items-center gap-1.5 rounded-sm px-1.5 text-small text-muted-foreground tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5"
      >
        <Gauge />
        {usage.measured ? `${compact.format(total)} tokens · ` : ""}
        {formatDuration(usage.ms)}
      </span>
    </Tooltip>
  );
};
