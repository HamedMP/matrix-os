import { CircleAlert } from "lucide-react";

import { Button } from "./button";
import { Kbd } from "./kbd";

type ApprovalCardProps = {
  readonly asker: string;
  readonly when: string;
  readonly question: string;
  readonly command: string;
  readonly busy: boolean;
  readonly onApprove: () => void;
  readonly onDeny: () => void;
};

const ApprovalCard = ({ asker, when, question, command, busy, onApprove, onDeny }: ApprovalCardProps) => (
  <section
    aria-label={`${asker} is asking`}
    tabIndex={-1}
    data-approval=""
    className="flex flex-col gap-2.5 rounded-lg border-2 border-status-needs-you bg-status-needs-you-tint px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
    onKeyDown={(event) => {
      if (busy || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "1") onApprove();
      if (event.key === "2") onDeny();
    }}
  >
    <header className="flex items-center gap-1.5 text-small">
      <CircleAlert aria-hidden="true" className="size-3.5 text-status-needs-you-text" />
      <span className="font-medium text-status-needs-you-text">{`${asker} is asking`}</span>
      <span className="text-muted-foreground">{`· ${when}`}</span>
      <span className="flex-1" />
      <Kbd>⌘J</Kbd>
    </header>
    <p className="text-chat text-foreground">{question}</p>
    <pre className="max-h-40 overflow-auto rounded-md bg-background px-3 py-2 font-mono text-mono whitespace-pre-wrap text-foreground wrap-anywhere">
      {command}
    </pre>
    <div className="flex items-center gap-2">
      <Button variant="primary" size="md" disabled={busy} onClick={onApprove}>
        Approve
        <Kbd>1</Kbd>
      </Button>
      <Button size="md" disabled={busy} onClick={onDeny}>
        Deny
        <Kbd>2</Kbd>
      </Button>
    </div>
  </section>
);

export { ApprovalCard };
