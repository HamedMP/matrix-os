"use client";

import { useEffect, useRef, useState } from "react";

export interface FileRenameState {
  name: string;
  commit: (next: string) => void;
  cancel: () => void;
}

/** Inline rename for a file row, tile or column entry: Enter or blur commits, Esc cancels. */
export function RenameInput({ name, commit, cancel }: { name: string; commit: (next: string) => void; cancel: () => void }) {
  const [value, setValue] = useState(name);
  const ref = useRef<HTMLInputElement>(null);
  const settled = useRef(false);
  /** Only a blur after the input really had focus commits (a menu returning focus must not end the rename). */
  const hadFocus = useRef(false);
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    // Focus after the menu that started the rename has closed and handed focus back to its trigger.
    const frame = requestAnimationFrame(() => {
      input.focus();
      const dot = name.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : name.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [name]);
  return (
    <input
      ref={ref}
      aria-label={`Rename ${name}`}
      value={value}
      maxLength={255}
      className="min-w-0 flex-1 rounded border px-1 text-[13px] outline-none"
      style={{ borderColor: "var(--accent, #3b82f6)", background: "var(--bg-surface, #fff)" }}
      onChange={(event) => setValue(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") { settled.current = true; commit(value); }
        else if (event.key === "Escape") { settled.current = true; cancel(); }
      }}
      onFocus={() => { hadFocus.current = true; }}
      onBlur={() => { if (!settled.current && hadFocus.current) commit(value); }}
    />
  );
}
