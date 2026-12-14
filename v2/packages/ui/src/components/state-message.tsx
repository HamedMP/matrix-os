import { cva } from "class-variance-authority";
import type { ReactNode } from "react";

type Tone = "neutral" | "working" | "warning" | "failed";

const badge = cva("grid size-10 place-items-center rounded-full [&_svg]:size-4.5", {
  variants: {
    tone: {
      neutral: "border border-border bg-muted text-muted-foreground",
      working: "bg-status-working-tint text-status-working",
      warning: "bg-status-needs-you-tint text-status-needs-you",
      failed: "bg-status-failed-tint text-status-failed",
    },
  },
});

type StateMessageProps = {
  readonly icon: ReactNode;
  readonly title: string;
  readonly body: string;
  readonly tone?: Tone;
  readonly action?: ReactNode;
};

const StateMessage = ({ icon, title, body, tone = "neutral", action }: StateMessageProps) => (
  <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
    <span aria-hidden="true" className={badge({ tone })}>
      {icon}
    </span>
    <h2 className="mt-1 text-heading text-balance">{title}</h2>
    <p className="max-w-64 text-small text-muted-foreground text-pretty">{body}</p>
    {action === undefined ? null : <div className="mt-1 flex gap-2">{action}</div>}
  </div>
);

export { StateMessage, type Tone as StateTone };
