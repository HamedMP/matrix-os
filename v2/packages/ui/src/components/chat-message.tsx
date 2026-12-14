import { Check, Copy } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Tooltip } from "./tooltip";

const UserMessage = ({ children, images }: { readonly children?: ReactNode; readonly images?: ReactNode }) => (
  <div className="flex max-w-[min(85%,36rem)] flex-col items-end gap-1.5 self-end">
    {images ? <div className="flex flex-wrap justify-end gap-1.5">{images}</div> : null}
    {children ? (
      <div className="w-fit rounded-2xl bg-chat-user-bubble px-3.5 py-2.5 text-chat whitespace-pre-wrap text-foreground wrap-anywhere">
        {children}
      </div>
    ) : null}
  </div>
);

type MessageMetaProps = { readonly text: string; readonly detail: string };

const MessageMeta = ({ text, detail }: MessageMetaProps) => {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      (error: unknown) => {
        if (!(error instanceof Error)) throw error;
        console.warn("copy failed", error.name);
      },
    );
  };
  return (
    <div className="flex h-6 items-center gap-2 text-caption text-faint-foreground tabular-nums">
      <Tooltip label={copied ? "Copied" : "Copy"}>
        <button
          type="button"
          aria-label="Copy message"
          onClick={copy}
          className="relative grid size-5 place-items-center rounded-sm text-muted-foreground outline-none before:absolute before:-inset-1 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5"
        >
          {copied ? <Check /> : <Copy />}
        </button>
      </Tooltip>
      <span className="truncate">{detail}</span>
    </div>
  );
};

const ThinkingLine = ({ label }: { readonly label: string }) => (
  <div role="status" className="flex h-6 items-center gap-2 text-body text-muted-foreground">
    <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-status-working" />
    <span className="animate-pulse">{label}</span>
  </div>
);

export { MessageMeta, ThinkingLine, UserMessage };
