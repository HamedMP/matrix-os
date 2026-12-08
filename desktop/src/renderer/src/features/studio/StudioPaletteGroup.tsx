import { Command } from "cmdk";
import { formatShortcut, studioCommands, useRegistry, visibleEntries } from "@matrix-os/ui/studio";
import { useDesktopFlagLookup, useDesktopStudioGate } from "./use-desktop-studio-flags";

/** Lists every `registerStudioCommand` entry in Electron's ⌘K palette, grouped by the command's group. */
export function StudioPaletteGroup({ run }: { run: (fn: () => void) => void }) {
  const isFlagOn = useDesktopFlagLookup();
  const shell = useDesktopStudioGate((s) => s.shell);
  const commands = visibleEntries(useRegistry(studioCommands), isFlagOn);
  // Studio's registries are part of Studio: with studio_v2_shell off nothing registered shows.
  if (shell !== true || commands.length === 0) return null;
  const groups = [...new Set(commands.map((command) => command.group))];
  return (
    <>
      {groups.map((group) => (
        <Command.Group key={group} heading={group} style={{ color: "var(--text-tertiary)" }}>
          {commands.filter((command) => command.group === group).map((command) => (
            <Command.Item
              key={command.id}
              value={`${command.title} ${command.id}`}
              keywords={command.keywords ? [...command.keywords] : undefined}
              onSelect={() => run(command.run)}
              data-instant-list-hover
              className="flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-2 text-sm data-[selected=true]:bg-[var(--bg-selected)]"
              style={{ color: "var(--text-primary)" }}
            >
              <span style={{ color: "var(--text-tertiary)" }}>{command.icon ? <command.icon size={14} aria-hidden /> : null}</span>
              <span className="min-w-0 flex-1 truncate">{command.title}</span>
              {command.context ? <span className="truncate text-xs" style={{ color: "var(--text-tertiary)" }}>{command.context}</span> : null}
              {command.shortcut ? <kbd className="text-xs" style={{ color: "var(--text-tertiary)" }}>{formatShortcut(command.shortcut)}</kbd> : null}
            </Command.Item>
          ))}
        </Command.Group>
      ))}
    </>
  );
}
