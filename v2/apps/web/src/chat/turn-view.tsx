import { TurnCheckpoint } from "./checkpoint";
import type { Failure, HarnessKind } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { MessageMeta, ThinkingLine, UserMessage } from "@mos/ui/components/chat-message";
import { DiffView } from "@mos/ui/components/diff-view";
import { StatusPill } from "@mos/ui/components/status";
import { RotateCcw } from "lucide-react";

import { Markdown } from "../files/markdown/render";
import { PendingApproval } from "./approval";
import { SentImage } from "./sent-image";
import { formatDuration, type TurnView } from "./timeline";
import { turnPlan, turnEdits } from "./turn-details";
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
  const edits = turnEdits(view.work);
  const plan = turnPlan(view.work);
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
      {view.directions?.map(({ text, id }) => (
        <UserMessage key={id}>{text}</UserMessage>
      ))}
      {plan.length ? (
        <details open={view.running} className="rounded-lg border border-border px-3 py-2 text-small">
          <summary className="cursor-pointer font-medium">
            Plan · {plan.filter((task) => task.status === "completed").length} of {plan.length} done
          </summary>
          <ol className="mt-2 flex flex-col gap-1">
            {plan.map((task) => (
              <li key={task.key} className="flex items-start gap-2">
                <span className="w-20 shrink-0 text-muted-foreground">
                  {task.status === "completed" ? "Done" : task.status === "in_progress" ? "In progress" : "Next"}
                </span>
                <span className="wrap-anywhere">{task.content}</span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      {edits.length ? (
        <details className="min-w-0 overflow-hidden rounded-lg border border-border">
          <summary className="cursor-pointer px-3 py-2 text-small font-medium">
            Edit previews · {edits.length} {edits.length === 1 ? "file" : "files"}
          </summary>
          <div className="max-h-80 overflow-y-auto">
            <DiffView files={edits} truncated={false} />
          </div>
          <p className="px-3 py-2 text-caption text-muted-foreground">
            From completed edit tools. Other changes may appear in the working tree.
          </p>
        </details>
      ) : null}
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
      {view.turn.checkpoint ? <TurnCheckpoint turn={view.turn} /> : null}
    </article>
  );
};
