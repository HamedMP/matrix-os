import type { Failure, HarnessKind } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { MessageMeta, ThinkingLine, UserMessage } from "@mos/ui/components/chat-message";
import { StatusPill } from "@mos/ui/components/status";
import { RotateCcw } from "lucide-react";

import { Markdown } from "../files/markdown/render";
import { PendingApproval } from "./approval";
import { SentImage } from "./sent-image";
import { formatDuration, type TurnView } from "./timeline";
import { TurnWork } from "./work";

const resetText = (failure: Failure) => {
  if (!failure.resetAt) return "";
  const at = new Date(failure.resetAt);
  return ` Resets at ${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`;
};

const FailureLine = ({ failure, onRetry }: { failure: Failure; onRetry: (() => void) | undefined }) => (
  <div className="flex flex-wrap items-center gap-2 text-body">
    <StatusPill status="failed" />
    <span className="text-muted-foreground">{`${failure.message}${resetText(failure)}`}</span>
    {onRetry ? (
      <Button size="sm" onClick={onRetry}>
        <RotateCcw />
        Retry
      </Button>
    ) : null}
  </div>
);

type TurnBlockProps = {
  readonly view: TurnView;
  readonly harness: HarnessKind;
  readonly model: string;
  readonly onRetry: (() => void) | undefined;
};

export const TurnBlock = ({ view, harness, model, onRetry }: TurnBlockProps) => {
  const idle = view.running && !view.answer && view.asking.length === 0;
  const runningTool = view.work.some((entry) => entry.kind === "tool" && entry.call.status === "running");
  const stoppedQuietly = view.turn.status === "interrupted" && view.work.length === 0 && !view.answer;
  const detail = [
    model,
    view.elapsedMs === null ? null : formatDuration(view.elapsedMs),
    view.turn.status === "interrupted" ? "Stopped" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <article className="flex flex-col gap-3" aria-label={view.prompt ?? "Image message"}>
      {view.prompt || view.images.length > 0 ? (
        <UserMessage
          images={
            view.images.length > 0 ? view.images.map((image) => <SentImage key={image.id} image={image} />) : undefined
          }
        >
          {view.prompt}
        </UserMessage>
      ) : null}
      <TurnWork view={view} />
      {view.asking.map((approval) => (
        <PendingApproval key={approval.id} approval={approval} harness={harness} />
      ))}
      {view.answer ? (
        <div className="flex flex-col gap-1">
          <Markdown source={view.answer.text} />
          {view.running ? null : <MessageMeta text={view.answer.text} detail={detail} />}
        </div>
      ) : null}
      {idle && !runningTool ? <ThinkingLine label={view.work.length > 0 ? "Working…" : "Thinking…"} /> : null}
      {stoppedQuietly ? <p className="text-small text-muted-foreground">You stopped this response.</p> : null}
      {view.failure ? <FailureLine failure={view.failure} onRetry={onRetry} /> : null}
    </article>
  );
};
