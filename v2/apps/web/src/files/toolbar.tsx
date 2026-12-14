import type { FileEntry } from "@mos/contracts";
import { IconButton } from "@mos/ui/components/icon-button";
import { IconSegments } from "@mos/ui/components/icon-segments";
import { SearchInput } from "@mos/ui/components/search-field";
import {
  Columns3,
  Eye,
  EyeOff,
  FilePlus,
  FolderPlus,
  GalleryVertical,
  LayoutGrid,
  List,
  PanelRight,
  Upload,
} from "lucide-react";
import type { KeyboardEvent, RefObject } from "react";

import { ViewOptions } from "./arrange";
import { createEntry, uploadFiles } from "./file-ops";
import { pickFiles } from "./pick-files";
import { useFiles } from "./use-files";
import { layoutFor, setFilesLayout, toggleHidden, togglePreview, useFilesPrefs } from "./view-state";

const layouts = [
  { value: "icons", label: "Icons", icon: <LayoutGrid /> },
  { value: "list", label: "List", icon: <List /> },
  { value: "columns", label: "Columns", icon: <Columns3 /> },
  { value: "gallery", label: "Gallery", icon: <GalleryVertical /> },
] as const;

export const focusFolderContent = (from: Element) => {
  const target = from.closest("[data-files-browser]")?.querySelector("[data-files-focus]");
  if (target instanceof HTMLElement) target.focus();
};

type FolderToolsProps = {
  readonly folder: FileEntry;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly searchRef: RefObject<HTMLInputElement | null>;
};

export const FolderTools = ({ folder, query, onQuery, searchRef }: FolderToolsProps) => {
  const files = useFiles();
  const prefs = useFilesPrefs();
  const refocus = () =>
    requestAnimationFrame(() => {
      if (searchRef.current) focusFolderContent(searchRef.current);
    });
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
  const available = files.availability === "available";
  return (
    <span className="flex shrink-0 items-center gap-1">
      <span className="mr-1 hidden w-48 @2xl/browser:block">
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
      {available ? (
        <span className="mr-1 flex">
          <IconButton
            size="sm"
            label="New file ⌘N"
            icon={<FilePlus />}
            onClick={() => void createEntry(files, folder.path, "file")}
          />
          <IconButton
            size="sm"
            label="New folder ⇧⌘N"
            icon={<FolderPlus />}
            onClick={() => void createEntry(files, folder.path, "folder")}
          />
          <IconButton
            size="sm"
            label="Add files ⌘U"
            icon={<Upload />}
            onClick={() => void pickFiles().then((picked) => uploadFiles(files, folder.path, picked))}
          />
        </span>
      ) : null}
      <IconSegments
        label="View"
        segments={layouts}
        value={layoutFor(prefs, folder.path)}
        onValueChange={(view) => {
          setFilesLayout(folder.path, view);
          refocus();
        }}
      />
      <span className="ml-1 flex">
        <ViewOptions folder={folder.path} />
      </span>
      <span className="ml-1 flex">
        <IconButton
          size="sm"
          label={prefs.hidden ? "Hide hidden files ⇧⌘." : "Show hidden files ⇧⌘."}
          icon={prefs.hidden ? <EyeOff /> : <Eye />}
          active={prefs.hidden}
          onClick={toggleHidden}
        />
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
