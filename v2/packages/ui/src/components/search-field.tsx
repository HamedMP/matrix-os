import { Search } from "lucide-react";
import type { KeyboardEvent, Ref } from "react";

import { Kbd } from "./kbd";

type SearchFieldProps = {
  readonly placeholder: string;
  readonly shortcut: string;
  readonly onOpen: () => void;
};

const SearchField = ({ placeholder, shortcut, onOpen }: SearchFieldProps) => (
  <button
    type="button"
    onClick={onOpen}
    className="flex h-control w-full items-center gap-2 rounded-sm bg-sidebar-selected/60 px-2 text-body text-muted-foreground outline-none hover:bg-sidebar-selected focus-visible:ring-2 focus-visible:ring-ring"
  >
    <Search className="size-4 shrink-0" aria-hidden="true" />
    <span className="flex-1 truncate text-left">{placeholder}</span>
    <Kbd>{shortcut}</Kbd>
  </button>
);

type SearchInputProps = {
  readonly label: string;
  readonly placeholder: string;
  readonly shortcut?: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly ref?: Ref<HTMLInputElement> | undefined;
};

const SearchInput = ({ label, placeholder, shortcut, value, onValueChange, onKeyDown, ref }: SearchInputProps) => (
  <label className="flex h-control w-full items-center gap-2 rounded-sm bg-sidebar-selected/60 px-2 text-body text-muted-foreground focus-within:ring-2 focus-within:ring-ring hover:bg-sidebar-selected">
    <Search className="size-4 shrink-0" aria-hidden="true" />
    <input
      ref={ref}
      type="search"
      aria-label={label}
      placeholder={placeholder}
      value={value}
      maxLength={80}
      autoComplete="off"
      spellCheck={false}
      onChange={(event) => onValueChange(event.target.value)}
      onKeyDown={onKeyDown}
      className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
    />
    {value === "" && shortcut ? <Kbd>{shortcut}</Kbd> : null}
  </label>
);

export { SearchField, SearchInput };
