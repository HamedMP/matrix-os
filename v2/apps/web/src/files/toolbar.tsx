import { IconButton } from "@mos/ui/components/icon-button";
import { IconSegments } from "@mos/ui/components/icon-segments";
import { SearchInput } from "@mos/ui/components/search-field";
import { Columns3, LayoutGrid, List, PanelRight } from "lucide-react";
import type { KeyboardEvent, RefObject } from "react";

import { setFilesLayout, togglePreview, useFilesPrefs } from "./view-state";

const layouts = [
  { value: "icons", label: "Icons", icon: <LayoutGrid /> },
  { value: "list", label: "List", icon: <List /> },
  { value: "columns", label: "Columns", icon: <Columns3 /> },
] as const;

export const focusFolderContent = (from: Element) => {
  const target = from.closest("[data-files-browser]")?.querySelector("[data-files-focus]");
  if (target instanceof HTMLElement) target.focus();
};

type FolderToolsProps = {
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly searchRef: RefObject<HTMLInputElement | null>;
};

export const FolderTools = ({ query, onQuery, searchRef }: FolderToolsProps) => {
  const prefs = useFilesPrefs();
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (query !== "") onQuery("");
      else focusFolderContent(event.currentTarget);
    } else if (event.key === "ArrowDown" || event.key === "Enter") {
      event.preventDefault();
      focusFolderContent(event.currentTarget);
    }
  };
  return (
    <span className="flex shrink-0 items-center gap-1">
      <span className="mr-1 w-48">
        <SearchInput
          ref={searchRef}
          label="Search this folder"
          placeholder="Search this folder"
          shortcut="⌘F"
          value={query}
          onValueChange={onQuery}
          onKeyDown={onKeyDown}
        />
      </span>
      <IconSegments
        label="View"
        segments={layouts}
        value={prefs.view}
        onValueChange={(view) => {
          setFilesLayout(view);
          requestAnimationFrame(() => {
            if (searchRef.current) focusFolderContent(searchRef.current);
          });
        }}
      />
      <span className="ml-1 flex">
        <IconButton
          size="sm"
          label={prefs.preview ? "Hide preview ⇧⌘P" : "Show preview ⇧⌘P"}
          icon={<PanelRight />}
          active={prefs.preview}
          onClick={togglePreview}
        />
      </span>
    </span>
  );
};
