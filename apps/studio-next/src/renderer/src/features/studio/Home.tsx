import { Button, EmptyState } from "@matrix-os/studio-ui";
import { Folder, MessageSquare, Terminal } from "lucide-react";
import { fixtureActive } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import { useComputerFilter } from "@/shell/computer-filter";
import { useRunCommand } from "@/shell/commands";

/** 3b.13 "nothing open": Studio/Empty state + Add project + key hints. */
export function StudioHome() {
  const run = useRunCommand();
  const { computers } = useComputers();
  const only = useComputerFilter((state) => state.slot);
  const where = fixtureActive("figma") ? "matrix-os" : computers.find((computer) => computer.slot === only)?.label;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1 bg-surface-base">
      <EmptyState
        icon={Terminal}
        title={where ? `Nothing open in ${where}` : "Nothing open"}
        description="Start a chat or terminal."
        actions={
          <>
            <Button variant="primary" icon={MessageSquare} onClick={() => run("chat.new")}>New chat</Button>
            <Button variant="outline" icon={Terminal} onClick={() => run("terminal.new")}>New terminal</Button>
          </>
        }
      />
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
