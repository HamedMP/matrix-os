import { Command } from "lucide-react";
import { useEffect, useState, type KeyboardEvent } from "react";
import { create } from "zustand";
import { Dialog, PaletteRow } from "@matrix-os/studio-ui";
import { useClient } from "@/platform/client";
import { formatKeys, IS_MAC, matchesKeys } from "@/platform/keys";
import { shellContext } from "@/platform/shell-context";
import { runQuickCommand, useQuickCommands, type QuickCommand } from "./data/quick-commands";
import { recording } from "./ShortcutOverrides";

/** The "Run a quick command" picker (palette command `quick-commands.run`). */
export const useQuickPicker = create<{ open: boolean; set(open: boolean): void }>((set) => ({ open: false, set: (open) => set({ open }) }));

/** Where a quick command runs, in the palette and the table ("matrix-os", "all projects"). */
export const scopeLabel = (command: QuickCommand): string => command.scope?.projectName ?? "all projects";

/**
 * Quick commands' keys and picker (18.16). A quick command's keys run it from anywhere (window
 * capture, like rebound shortcuts) unless a dialog is open or Shortcuts is recording. Renders the
 * picker dialog only while open.
 */
export function QuickCommandsOverlay() {
  const client = useClient();
  const commands = useQuickCommands((state) => state.commands);
  const open = useQuickPicker((state) => state.open);

  useEffect(() => {
    const bound = commands.filter((command) => command.keys);
    if (bound.length === 0) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (recording.active || event.defaultPrevented || event.isComposing || document.querySelector("[aria-modal=true]")) return;
      const command = bound.find((candidate) => matchesKeys(event, candidate.keys, IS_MAC));
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      void runQuickCommand(shellContext(client), command);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [client, commands]);

  return open ? <QuickPicker commands={commands} onClose={() => useQuickPicker.getState().set(false)} /> : null;
}

function QuickPicker({ commands, onClose }: { commands: readonly QuickCommand[]; onClose(): void }) {
  const client = useClient();
  const [index, setIndex] = useState(0);
  const run = (command: QuickCommand | undefined) => {
    if (!command) return;
    onClose();
    void runQuickCommand(shellContext(client), command);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setIndex((current) => Math.min(current + 1, commands.length - 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setIndex((current) => Math.max(current - 1, 0)); }
    else if (event.key === "Enter") { event.preventDefault(); run(commands[index]); }
  };
  return (
    <Dialog open onClose={onClose} title="Run a quick command" width={520}>
      {/* The list takes focus so ↑/↓ and ↵ work at once; Esc closes the dialog. */}
      <div role="listbox" aria-label="Quick commands" tabIndex={0} autoFocus onKeyDown={onKeyDown} className="-mx-2 flex max-h-[320px] flex-col overflow-y-auto outline-none">
        {commands.length === 0 ? <p className="type-small m-0 px-2.5 py-2 text-text-muted">No quick commands yet. Add them in Settings › Quick commands.</p> : null}
        {commands.map((command, at) => (
          <PaletteRow
            key={command.id}
            icon={Command}
            label={command.name}
            context={`${command.run} · ${scopeLabel(command)}`}
            keys={command.keys ? formatKeys(command.keys, IS_MAC) : null}
            highlighted={at === index}
            onHover={() => setIndex(at)}
            onSelect={() => run(command)}
          />
        ))}
      </div>
    </Dialog>
  );
}
