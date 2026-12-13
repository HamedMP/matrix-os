import type { ChangeEvent, KeyboardEvent, Ref } from "react";
import { STUDIO_KIND_ICONS } from "../icon-map.js";
import { Kbd } from "./Kbd.js";
import { studioShortcut } from "../model/shortcuts.js";

export interface SidebarSearchProps {
  onClick?(): void;
  ariaLabel?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  shortcut?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  inputRef?: Ref<HTMLInputElement>;
}

/** Figma Sidebar search `3030:179` (default, focus). */
export function SidebarSearch({ onClick, ariaLabel, value, onChange, placeholder = "Search", shortcut = studioShortcut("studio.palette"), onKeyDown, inputRef }: SidebarSearchProps) {
  const Icon = STUDIO_KIND_ICONS.search;
  return (
    <label className="st-sidebar-search">
      <Icon aria-hidden strokeWidth={1.75} />
      <input
        ref={inputRef}
        onClick={onClick}
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {shortcut && !value ? <Kbd shortcut={shortcut} /> : null}
    </label>
  );
}
