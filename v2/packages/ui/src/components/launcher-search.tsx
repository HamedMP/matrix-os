import { Input } from "@base-ui/react/input";
import { Search } from "lucide-react";
import type { KeyboardEvent, Ref } from "react";

type LauncherSearchProps = {
  readonly ref?: Ref<HTMLInputElement>;
  readonly label: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
};

const LauncherSearch = ({ ref, label, value, onValueChange, onKeyDown }: LauncherSearchProps) => (
  <label className="flex h-11 w-full items-center gap-2.5 rounded-full border border-border bg-popover px-4 text-muted-foreground shadow-[0_1px_2px_var(--shadow-contact)] focus-within:border-ring">
    <Search className="size-4 shrink-0" aria-hidden="true" />
    <Input
      ref={ref}
      aria-label={label}
      value={value}
      onValueChange={(next) => onValueChange(next)}
      onKeyDown={onKeyDown}
      placeholder={`${label}…`}
      maxLength={60}
      autoComplete="off"
      spellCheck={false}
      className="h-full min-w-0 flex-1 bg-transparent text-body text-foreground outline-none placeholder:text-muted-foreground"
    />
  </label>
);

export { LauncherSearch };
