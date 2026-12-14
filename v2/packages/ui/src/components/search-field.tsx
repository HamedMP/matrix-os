import { Search } from "lucide-react";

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

export { SearchField };
