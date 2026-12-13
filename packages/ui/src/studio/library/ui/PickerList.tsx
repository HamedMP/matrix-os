"use client";

import { Search } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { Row } from "./shared";

export interface PickerItem {
  id: string;
  label: string;
  content?: ReactNode;
  disabled?: boolean;
}

export function PickerList({ label, placeholder, query, onQuery, items, onSelect, empty, controls }: {
  label: string; placeholder?: string; query: string; onQuery: (value: string) => void;
  items: readonly PickerItem[]; onSelect: (id: string) => void; empty?: ReactNode; controls?: ReactNode;
}) {
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string>();
  const enabled = items.filter(item => !item.disabled);
  const active = enabled.find(item => item.id === selected) ?? enabled[0];
  const optionId = (id: string) => `${listId}-${encodeURIComponent(id)}`;
  return <>
    <label className="st-lib-search">
      <Search size={16} aria-hidden />
      <input type="search" role="combobox" aria-label={label} aria-controls={listId} aria-expanded
        aria-autocomplete="list" aria-activedescendant={active ? optionId(active.id) : undefined}
        value={query} placeholder={placeholder} onChange={event => { setSelected(undefined); onQuery(event.target.value); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || !active) return;
          if (event.key === "Enter") {
            event.preventDefault();
            onSelect(active.id);
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const offset = event.key === "ArrowUp" ? -1 : 1;
            const next = enabled[(enabled.indexOf(active) + offset + enabled.length) % enabled.length];
            if (!next) return;
            setSelected(next.id);
            list.current?.ownerDocument.getElementById(optionId(next.id))?.scrollIntoView?.({ block: "nearest" });
          }
        }} />
    </label>
    {controls}
    <div role="listbox" aria-label={label} className="st-lib-picker-list" id={listId} ref={list}>
      {items.map(item => <Row key={item.id} id={optionId(item.id)} role="option" tabIndex={-1}
        aria-label={item.label} aria-selected={item.id === active?.id} disabled={item.disabled}
        onPointerMove={() => { if (!item.disabled) setSelected(item.id); }} onClick={() => onSelect(item.id)}>
        {item.content ?? item.label}
      </Row>)}
    </div>
    {!items.length && empty}
  </>;
}
