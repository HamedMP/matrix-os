import { Check, Circle, CircleAlert, LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";

type StepState = "waiting" | "running" | "done" | "failed";

type JoinStepsProps = {
  readonly steps: readonly { readonly label: string; readonly state: StepState }[];
};

const glyph: Record<StepState, ReactNode> = {
  waiting: <Circle className="text-faint-foreground" />,
  running: <LoaderCircle className="animate-spin text-status-working motion-reduce:animate-none" />,
  done: <Check className="text-status-done" />,
  failed: <CircleAlert className="text-status-failed" />,
};

const JoinSteps = ({ steps }: JoinStepsProps) => (
  <ol className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption">
    {steps.map((step) => (
      <li
        key={step.label}
        data-state={step.state}
        className="flex items-center gap-1 text-muted-foreground data-[state=running]:text-foreground data-[state=waiting]:text-faint-foreground [&_svg]:size-3.5 [&_svg]:shrink-0"
      >
        {glyph[step.state]}
        <span>{step.label}</span>
      </li>
    ))}
  </ol>
);

export { JoinSteps, type StepState };
