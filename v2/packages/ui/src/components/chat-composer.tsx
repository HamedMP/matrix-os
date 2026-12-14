import { ArrowUp, Square } from "lucide-react";
import {
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { cn } from "../lib/utils";
import { Tooltip } from "./tooltip";

type ComposerMenuSlot = { readonly node: ReactNode; readonly listId: string; readonly activeOptionId: string | null };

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
  readonly attachments?: ReactNode;
  readonly notice?: ReactNode;
  readonly menu?: ComposerMenuSlot | null;
  readonly onInputKey?: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  readonly onCursor?: (cursor: number) => void;
  readonly onFiles?: (files: readonly File[]) => void;
  readonly maxLength?: number;
  readonly inputRef?: RefObject<HTMLTextAreaElement | null>;
  readonly autoFocus?: boolean;
};

const sendClass =
  "grid size-7 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground outline-none transition-transform duration-(--duration-press) ease-press active:scale-[0.97] hover:bg-primary/85 focus-visible:ring-2 focus-visible:ring-ring disabled:bg-faint-foreground disabled:text-background [&_svg]:size-3.5";

const filesOf = (list: DataTransfer | null) => [...(list?.files ?? [])];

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
  attachments,
  notice,
  menu,
  onInputKey,
  onCursor,
  onFiles,
  maxLength = 128_000,
  inputRef,
  autoFocus = false,
}: ChatComposerProps) => {
  const [dropping, setDropping] = useState(false);
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (onInputKey?.(event)) return;
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (canSubmit && !busy) onSubmit();
  };
  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = filesOf(event.clipboardData);
    if (!onFiles || files.length === 0) return;
    event.preventDefault();
    onFiles(files);
  };
  const dragOver = (event: DragEvent<HTMLFormElement>) => {
    if (!onFiles || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDropping(true);
  };
  const drop = (event: DragEvent<HTMLFormElement>) => {
    setDropping(false);
    const files = filesOf(event.dataTransfer);
    if (!onFiles || files.length === 0) return;
    event.preventDefault();
    onFiles(files);
  };
  const report = (target: HTMLTextAreaElement) => onCursor?.(target.selectionStart);
  return (
    <div className="relative flex w-full flex-col">
      {menu ? <div className="absolute inset-x-0 bottom-full z-30 pb-2">{menu.node}</div> : null}
      {notice}
      <form
        className={cn(
          "relative z-10 flex w-full flex-col gap-2.5 rounded-xl border border-border bg-card px-3.5 pt-3 pb-2.5 shadow-xs transition-colors duration-(--duration-press) focus-within:border-input",
          dropping && "border-ring",
        )}
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit && !busy) onSubmit();
        }}
        onDragOver={dragOver}
        onDragLeave={() => setDropping(false)}
        onDrop={drop}
      >
        {attachments}
        <textarea
          ref={inputRef}
          aria-label={label}
          placeholder={placeholder}
          value={value}
          rows={1}
          maxLength={maxLength}
          autoFocus={autoFocus}
          spellCheck
          {...(menu
            ? {
                role: "combobox",
                "aria-expanded": true,
                "aria-controls": menu.listId,
                "aria-autocomplete": "list" as const,
                ...(menu.activeOptionId ? { "aria-activedescendant": menu.activeOptionId } : {}),
              }
            : {})}
          onChange={(event) => {
            onValueChange(event.target.value);
            report(event.target);
          }}
          onSelect={(event) => report(event.currentTarget)}
          onKeyDown={keyDown}
          onPaste={paste}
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
    </div>
  );
};

export { ChatComposer };
