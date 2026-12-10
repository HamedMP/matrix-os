import { ArrowLeft, Check, Layers, Mic, PanelLeft, Plus } from "lucide-react";
import { useRef, useState } from "react";
import mascotUrl from "@/assets/mascot-rabbit-flat.svg";
import rabbitMarkUrl from "@/assets/rabbit-mark.svg";
import trafficLightsUrl from "@/assets/traffic-lights.svg";
import { host } from "@/platform/client";
import { registry } from "@/platform/registry";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { ComputerMark, Dot, Icon, IconButton, MenuItem, MenuLabel, MenuSeparator, Popover } from "@matrix-os/studio-ui";
import { hasCommand, useRunCommand } from "./commands";
import { useComputerFilter } from "./computer-filter";

/** Studio/Titlebar (Figma 3b.13): traffic lights, brand + computer picker, agent, voice, sidebar, back. */
export function Titlebar({ width }: { width: number | "full" }) {
  const native = host?.platform === "mac";
  const runNamed = useRunCommand();
  const toggleSidebar = useWorkspace((state) => state.toggleSidebar);
  const sidebarOpen = useWorkspace((state) => state.sidebarOpen);
  return (
    <div
      className="app-drag flex h-9 shrink-0 items-center gap-1.5 bg-surface-chrome pr-2 pl-3.5"
      style={{ width: width === "full" ? "100%" : width }}
    >
      {/* macOS draws real traffic lights here; the frameless Windows/Linux window needs ours to close it;
          the web page is a browser tab, so it gets none (fake window dots there would do nothing). */}
      {native ? <div className="h-3 w-[52px] shrink-0" /> : host ? <TrafficLights /> : null}
      {host ? <div className="h-px w-2 shrink-0" /> : null}
      <BrandPicker />
      <div className="min-w-0 flex-1" />
      <div className="app-no-drag flex items-center gap-1.5">
        {/* The Matrix agent overlay (Phase 3) falls back to the Matrix master chat, which is the same agent. */}
        <IconButton label="Matrix agent" onClick={() => runNamed(hasCommand("agent.open") ? "agent.open" : "chat.master")}>
          <img src={mascotUrl} alt="" className="size-3.5" draggable={false} />
        </IconButton>
        {/* Voice shows once a feature handles it: no dead buttons. */}
        {hasCommand("voice.toggle") ? <IconButton icon={Mic} label="Voice" onClick={() => runNamed("voice.toggle")} /> : null}
        <IconButton icon={PanelLeft} label={sidebarOpen ? "Hide sidebar" : "Show sidebar"} onClick={toggleSidebar} />
        <IconButton icon={ArrowLeft} label="Back" onClick={() => runNamed("navigate.back")} />
      </div>
    </div>
  );
}

function TrafficLights() {
  const act = (action: "close" | "minimize" | "zoom") => host?.window(action);
  return (
    <div className="app-no-drag relative h-3 w-[52px] shrink-0">
      <img src={trafficLightsUrl} alt="" className="absolute inset-0 size-full" draggable={false} />
      {host ? (
        <>
          <button type="button" aria-label="Close window" className="absolute top-0 left-0 size-3 rounded-full" onClick={() => act("close")} />
          <button type="button" aria-label="Minimize window" className="absolute top-0 left-5 size-3 rounded-full" onClick={() => act("minimize")} />
          <button type="button" aria-label="Zoom window" className="absolute top-0 left-10 size-3 rounded-full" onClick={() => act("zoom")} />
        </>
      ) : null}
    </div>
  );
}

/** Brand + computer picker: choose which computer the sidebar shows, or all of them. */
function BrandPicker() {
  const runNamed = useRunCommand();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { computers } = useComputers();
  const filter = useComputerFilter((state) => state.slot);
  const setFilter = useComputerFilter((state) => state.set);
  const addCommand = registry.commands.find((command) => command.id === "computers.add");
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        title="Computers"
        className="app-no-drag flex h-6 items-center gap-1.5 rounded-md pr-1 hover:bg-sidebar-hover"
      >
        <span
          aria-hidden
          className="size-4 shrink-0"
          style={{
            background: "var(--brand-mark)",
            mask: `url(${rabbitMarkUrl}) center / 100% 100% no-repeat`,
            WebkitMask: `url(${rabbitMarkUrl}) center / 100% 100% no-repeat`,
          }}
        />
        <span className="type-body-strong text-text-primary">Matrix</span>
      </button>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label="Computers" width={260}>
        <MenuLabel>Computers</MenuLabel>
        <MenuItem
          selected={filter === null}
          onSelect={() => { setFilter(null); setOpen(false); }}
          lead={<Icon icon={Layers} size={16} className="text-text-muted" />}
          trail={filter === null ? <Icon icon={Check} size={14} className="text-text-muted" /> : null}
        >
          All computers
        </MenuItem>
        {computers.map((computer) => (
          <MenuItem
            key={computer.slot}
            selected={filter === computer.slot}
            onSelect={() => { setFilter(computer.slot); setOpen(false); }}
            lead={<ComputerMark identity={computer.identity} />}
            trail={filter === computer.slot
              ? <Icon icon={Check} size={14} className="text-text-muted" />
              : <Dot tone={computer.health === "online" ? "done" : computer.health === "offline" ? "idle" : "working"} />}
          >
            {computer.label}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem
          onSelect={() => { setOpen(false); runNamed("computers.add"); }}
          lead={<Icon icon={Plus} size={14} className="text-text-muted" />}
          disabled={!addCommand}
        >
          Bring a computer…
        </MenuItem>
      </Popover>
    </>
  );
}
