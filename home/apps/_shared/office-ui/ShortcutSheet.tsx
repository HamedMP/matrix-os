/**
 * The keyboard shortcut sheet of the office apps (spec 2788 X-4), moved from
 * Mail so Docs, Sheets, Calendar and Mail share it. `?` opens it from
 * anywhere that does not take typing.
 */
import { useEffect, useState } from "react";
import { Dialog } from "./Dialog";
import { KeyHint } from "./Display";

export interface ShortcutRow {
  label: string;
  /** Alternatives, each a key combination such as `["⌘", "S"]`. */
  keys: string[][];
}

export const MOD_KEY = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
}

/** Open state for the sheet: `?` outside text fields opens it, and pressing `?` again closes it. */
export function useShortcutSheet(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "?" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || isTyping(event.target)) return;
      event.preventDefault();
      if (!event.repeat) setOpen((value) => !value);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return [open, setOpen];
}

export function ShortcutSheet({ open, onClose, rows }: { open: boolean; onClose: () => void; rows: readonly ShortcutRow[] }) {
  return (
    <Dialog open={open} onClose={onClose} title="Keyboard shortcuts" size="md">
      <table className="oui-shortcuts">
        <tbody>
          {[...rows, { label: "Show keyboard shortcuts", keys: [["?"]] }].map((row) => (
            <tr key={row.label}>
              <th scope="row">{row.label}</th>
              <td>
                {row.keys.map((keys, index) => (
                  <span key={keys.join("+")} className="oui-shortcuts__combo">
                    {index > 0 && <span className="oui-shortcuts__or">or</span>}
                    <KeyHint keys={keys} />
                  </span>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}
