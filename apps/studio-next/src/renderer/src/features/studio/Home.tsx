import { Folder, MessageSquare, Terminal } from "lucide-react";
import { fixtureActive } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import { useComputerFilter } from "@/shell/computer-filter";
import { useRunCommand } from "@/shell/commands";
import { Button } from "@/ui/controls";
import { Icon } from "@/ui/icons";

/** 3b.13 "nothing open": Studio/Empty state + Add project + key hints. */
export function StudioHome() {
  const run = useRunCommand();
  const { computers } = useComputers();
  const only = useComputerFilter((state) => state.slot);
  const where = fixtureActive("figma") ? "matrix-os" : computers.find((computer) => computer.slot === only)?.label;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1 bg-surface-base">
      <div className="flex w-[420px] flex-col items-center gap-3 p-6">
        <div className="flex size-10 items-center justify-center rounded-[20px] bg-surface-hover">
          <Icon icon={Terminal} size={18} className="text-text-primary" />
        </div>
        <div className="flex w-full flex-col items-center gap-1 text-center">
          <p className="type-body-strong m-0 text-text-primary">{where ? `Nothing open in ${where}` : "Nothing open"}</p>
          <p className="type-small m-0 w-[340px] text-text-muted">Start a chat or terminal.</p>
        </div>
        <div className="flex items-start gap-2">
          <Button variant="primary" icon={MessageSquare} onClick={() => run("chat.new")}>New chat</Button>
          <Button variant="secondary" icon={Terminal} onClick={() => run("terminal.new")}>New terminal</Button>
        </div>
      </div>
      <Button variant="ghost" size="sm" icon={Folder} onClick={() => run("project.add")}>Add project</Button>
      <div className="h-6 w-px" />
      <div className="type-caption flex gap-[18px] text-text-faint">
        <span>⌘T terminal</span>
        <span>⌘N chat</span>
        <span>⌘K everything else</span>
      </div>
    </div>
  );
}
