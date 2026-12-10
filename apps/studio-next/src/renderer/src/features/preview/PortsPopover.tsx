import type { StudioPort } from "@matrix-os/contracts/studio";
import { Copy, ExternalLink, Globe } from "lucide-react";
import { IconButton, Popover } from "@matrix-os/studio-ui";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { usePreview } from "./model";
import { useComputerPorts, usePreviewComputer } from "./ports";

/** One dev server (Figma 17.3 row): ":5173", the program, "Main computer → localhost:5173", then its actions. */
export function PortRow({ port, computerLabel, onPreview, onOpenTab }: {
  port: StudioPort; computerLabel: string; onPreview(): void; onOpenTab?: () => void;
}) {
  const copy = () => {
    void navigator.clipboard.writeText(port.url).then(
      () => notify({ id: "ports-copy", tone: "success", title: "Link copied" }),
      () => notify({ id: "ports-copy", tone: "warning", title: "Couldn't copy the link" }),
    );
  };
  return (
    <div className="group flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-sidebar-hover">
      <button type="button" onClick={onPreview} className="flex min-w-0 flex-1 items-center gap-2.5 text-left" title={`Preview ${port.url}`}>
        <span className="type-mono-medium w-12 shrink-0 text-text-primary">:{port.port}</span>
        <span className="flex min-w-0 flex-col">
          <span className="type-small-medium truncate text-text-primary">{port.label}</span>
          <span className="type-caption truncate text-text-faint">{computerLabel} → localhost:{port.port}</span>
        </span>
      </button>
      <IconButton icon={Globe} label="Preview beside your work" size="sm" onClick={onPreview} />
      {onOpenTab ? <IconButton icon={ExternalLink} label="Open in a tab" size="sm" onClick={onOpenTab} /> : null}
      <IconButton icon={Copy} label="Copy link" size="sm" onClick={copy} />
    </div>
  );
}

/** 17.3 Ports (Figma `3084:33702`), from the status bar's "N ports": the active computer's dev servers. */
export function PortsPopover({ anchor, open, onClose }: { anchor: { readonly current: HTMLElement | null }; open: boolean; onClose(): void }) {
  const computer = usePreviewComputer();
  const { computers } = useComputers();
  const label = computers.find((candidate) => candidate.slot === computer)?.label ?? "Main computer";
  // The same steady list the status bar counts, so "N ports" and the rows agree.
  const ports = useComputerPorts(computer)?.steady ?? [];
  const preview = (port: StudioPort) => {
    usePreview.getState().setUrl(computer, port.url);
    useWorkspace.getState().showRightPanel("preview");
    onClose();
  };
  const openTab = (port: StudioPort) => {
    useWorkspace.getState().openTab({ kind: "browser", title: `:${port.port}`, computer, params: { url: port.url } });
    onClose();
  };
  return (
    <Popover anchor={anchor} open={open} onClose={onClose} side="top" align="end" width={360} label="Ports">
      <div className="flex items-center justify-between px-2 pt-1.5 pb-1">
        <span className="type-small-medium text-text-primary">Ports</span>
        <span className="type-caption text-text-faint">on {label}</span>
      </div>
      <div className="flex max-h-[320px] flex-col gap-px overflow-y-auto">
        {ports.map((port) => (
          <PortRow key={port.port} port={port} computerLabel={label} onPreview={() => preview(port)} onOpenTab={() => openTab(port)} />
        ))}
        {ports.length === 0 ? <div className="type-caption px-2 py-1.5 text-text-faint">Nothing is listening right now</div> : null}
      </div>
      <div className="type-caption border-t border-border-default px-2 pt-1.5 pb-1 text-text-faint">Preview beside your work, open in a tab, or copy the link.</div>
    </Popover>
  );
}
