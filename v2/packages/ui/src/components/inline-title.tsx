import { Pencil } from "lucide-react";
import { useState } from "react";

import { IconButton } from "./icon-button";

type InlineTitleProps = {
  readonly value: string;
  readonly editLabel: string;
  readonly onCommit: (value: string) => void;
  readonly maxLength?: number;
};

const InlineTitle = ({ value, editLabel, onCommit, maxLength = 80 }: InlineTitleProps) => {
  const [draft, setDraft] = useState<string | null>(null);
  const finish = (save: boolean) => {
    const next = draft?.trim() ?? "";
    setDraft(null);
    if (save && next && next !== value) onCommit(next);
  };

  if (draft !== null) {
    return (
      <input
        aria-label={editLabel}
        value={draft}
        maxLength={maxLength}
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter") finish(true);
          else if (event.key === "Escape") {
            event.stopPropagation();
            finish(false);
          }
        }}
        className="field-sizing-content min-w-24 rounded-sm bg-transparent text-title text-foreground outline-none ring-2 ring-ring/40"
      />
    );
  }

  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <h1 className="truncate text-title text-balance" onDoubleClick={() => setDraft(value)}>
        {value}
      </h1>
      <IconButton size="sm" label={editLabel} icon={<Pencil />} onClick={() => setDraft(value)} />
    </span>
  );
};

export { InlineTitle };
