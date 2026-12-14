import type { JoinProgress, JoinStep } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { JoinSteps, type StepState } from "@mos/ui/components/join-steps";
import { Check, CircleAlert, LoaderCircle, RotateCw } from "lucide-react";

const order: readonly JoinStep[] = ["check", "install", "join"];

const labels: Record<JoinStep, string> = {
  check: "Checking SSH",
  install: "Installing matrix-core",
  join: "Joined",
};

const stepState = (progress: JoinProgress, step: JoinStep): StepState => {
  const at = order.indexOf(progress.step);
  const index = order.indexOf(step);
  if (index < at) return "done";
  if (index > at) return "waiting";
  return progress.state === "running" ? "running" : progress.state;
};

const summary = (progress: JoinProgress) => {
  if (progress.state === "failed") return "Not joined yet";
  if (progress.step === "join" && progress.state === "done") return "Joined";
  return progress.detail ?? labels[progress.step];
};

const Lead = ({ progress }: { readonly progress: JoinProgress }) => {
  if (progress.state === "failed") return <CircleAlert className="text-status-failed" aria-label="Failed" />;
  if (progress.step === "join" && progress.state === "done")
    return <Check className="text-status-done" aria-label="Joined" />;
  return <LoaderCircle className="animate-spin text-status-working motion-reduce:animate-none" aria-label="Working" />;
};

export const JoinRow = ({ progress, onRetry }: { readonly progress: JoinProgress; readonly onRetry: () => void }) => (
  <li className="flex gap-3 border-b border-border px-4 py-3 last:border-b-0 [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0">
    <Lead progress={progress} />
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="truncate font-medium">{progress.computer?.name ?? progress.host}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-caption text-faint-foreground">
          {progress.computer && progress.computer.name !== progress.host ? progress.host : ""}
        </span>
        <span className="shrink-0 text-caption text-muted-foreground">{summary(progress)}</span>
      </div>
      <JoinSteps steps={order.map((step) => ({ label: labels[step], state: stepState(progress, step) }))} />
      {progress.state === "failed" ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-small text-pretty text-muted-foreground">{progress.detail}</p>
          <Button onClick={onRetry}>
            <RotateCw />
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  </li>
);
