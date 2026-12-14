import { useRef, useState, type KeyboardEvent } from "react";

import { cn } from "../lib/utils";

type FileNameInputProps = {
  readonly label: string;
  readonly initial: string;
  readonly folder?: boolean;
  readonly layout?: "row" | "tile";
  readonly onCommit: (name: string) => void;
  readonly onCancel: () => void;
};

const stemEnd = (name: string, folder: boolean) => {
  const dot = name.lastIndexOf(".");
  return folder || dot <= 0 ? name.length : dot;
};

const FileNameInput = ({ label, initial, folder = false, layout = "row", onCommit, onCancel }: FileNameInputProps) => {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    const name = value.trim();
    if (commit && name !== "" && name !== initial) onCommit(name);
    else onCancel();
  };
  const attach = (node: HTMLInputElement | null) => {
    if (node === null || node === document.activeElement) return;
    node.focus({ preventScroll: true });
    node.setSelectionRange(0, stemEnd(initial, folder));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
    }
  };
  return (
    <input
      ref={attach}
      aria-label={label}
      value={value}
      maxLength={255}
      spellCheck={false}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => finish(true)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        "h-5.5 min-w-0 rounded-sm border border-ring bg-background px-1 text-small text-foreground outline-none",
        layout === "row" ? "flex-1" : "w-full text-center",
      )}
    />
  );
};

export { FileNameInput };
