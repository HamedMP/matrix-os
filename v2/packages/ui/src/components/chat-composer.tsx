import { ArrowUp, Square } from "lucide-react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";

import { cn } from "../lib/utils";
import { Tooltip } from "./tooltip";

type ChatComposerProps = {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onStop?: () => void;
  readonly busy?: boolean;
  readonly canSubmit: boolean;
  readonly placeholder: string;
  readonly label: string;
  readonly tools?: ReactNode;
  readonly controls?: ReactNode;
  readonly maxLength?: number;
  readonly inputRef?: RefObject<HTMLTextAreaElement | null>;
  readonly autoFocus?: boolean;
};

const sendClass =
  "grid size-7 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground outline-none transition-transform duration-(--duration-press) ease-press active:scale-[0.97] hover:bg-primary/85 focus-visible:ring-2 focus-visible:ring-ring disabled:bg-faint-foreground disabled:text-background [&_svg]:size-3.5";

const ChatComposer = ({
  value,
  onValueChange,
  onSubmit,
  onStop,
  busy = false,
  canSubmit,
  placeholder,
  label,
  tools,
  controls,
  maxLength = 128_000,
  inputRef,
  autoFocus = false,
}: ChatComposerProps) => {
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (canSubmit && !busy) onSubmit();
  };
  return (
    <form
      className="flex w-full flex-col gap-2.5 rounded-xl border border-border bg-card px-3.5 pt-3 pb-2.5 shadow-xs transition-colors duration-(--duration-press) focus-within:border-input"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit && !busy) onSubmit();
      }}
    >
      <textarea
        ref={inputRef}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        rows={1}
        maxLength={maxLength}
        autoFocus={autoFocus}
        spellCheck
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={keyDown}
        className="max-h-60 min-h-6 w-full resize-none bg-transparent px-0.5 text-chat text-foreground outline-none [field-sizing:content] placeholder:text-faint-foreground"
      />
      <div className="flex min-w-0 items-center gap-1">
        {tools}
        <span className="flex-1" />
        {controls}
        {busy && onStop ? (
          <Tooltip label="Stop">
            <button type="button" aria-label="Stop" onClick={onStop} className={sendClass}>
              <Square className="fill-current" />
            </button>
          </Tooltip>
        ) : (
          <Tooltip label="Send ↵">
            <button type="submit" aria-label="Send" disabled={!canSubmit || busy} className={cn(sendClass)}>
              <ArrowUp />
            </button>
          </Tooltip>
        )}
      </div>
    </form>
  );
};

export { ChatComposer };
