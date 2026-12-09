import { useEffect, useRef, useState } from "react";
import { LockKeyhole, RefreshCw } from "lucide-react";
import { IconButton, Menu } from "@matrix-os/ui/studio";
import { Button } from "@matrix-os/ui";
import type { LocalSimulatorSource } from "../../../../shared/local-simulator-ipc";
import { invoke } from "../../lib/operator";
import { useStudioLifecycleEnabled } from "../settings/studio-lifecycle-flag";
import "./local-simulator.css";

const localSource: LocalSimulatorSource = {
  list: () => invoke("devices:simulator-list", {}),
  capture: deviceId => invoke("devices:simulator-capture", { deviceId }),
};

function VisiblePreview({ source }: { source: LocalSimulatorSource }) {
  const [inventory, setInventory] = useState<Awaited<ReturnType<LocalSimulatorSource["list"]>>>();
  const [selection, setSelection] = useState("");
  const [frame, setFrame] = useState<{ id: string; image: string | null }>();
  const refresh = useRef<() => void>(() => undefined);
  const device = inventory?.status === "ready"
    ? inventory.devices.find(item => item.id === selection) ?? inventory.devices[0]
    : undefined;
  useEffect(() => {
    let current = true;
    let running = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      if (!current || running || document.hidden) return;
      clearTimeout(timer);
      running = true;
      let delay = 2000;
      try {
        const next = await source.list();
        if (!current || document.hidden) return;
        if (next.status === "busy") { delay = 350; return; }
        setInventory(next);
        if (next.status !== "ready") { delay = 0; setFrame(undefined); return; }
        const selected = next.devices.find(item => item.id === selection) ?? next.devices[0];
        if (!selected) { setFrame(undefined); return; }
        const result = await source.capture(selected.id);
        if (!current || document.hidden) return;
        if (result.status === "busy") { delay = 350; return; }
        setFrame({ id: selected.id, image: result.status === "ready" ? result.image : null });
      } catch (error) {
        if (current) {
          console.warn("[simulator] preview read failed", error instanceof Error ? error.name : "UnknownError");
          setInventory({ status: "unavailable" });
          setFrame(undefined);
        }
        delay = 0;
      } finally {
        running = false;
        if (current && delay && !document.hidden) timer = setTimeout(read, delay);
      }
    }
    function visibility() {
      if (document.hidden) { clearTimeout(timer); setFrame(undefined); }
      else void read();
    }
    refresh.current = () => { void read(); };
    document.addEventListener("visibilitychange", visibility);
    void read();
    return () => { current = false; clearTimeout(timer); document.removeEventListener("visibilitychange", visibility); };
  }, [source, selection]);

  const image = frame?.id === device?.id ? frame?.image : undefined;
  let status = "Loading simulators…";
  if (inventory?.status === "unsupported") status = "iOS Simulator requires a Mac with Xcode.";
  else if (inventory?.status === "busy") status = "Simulator is busy. Refresh to try again.";
  else if (inventory?.status === "unavailable") status = "Simulator is unavailable. Open Xcode and refresh.";
  else if (inventory?.status === "ready") {
    if (!device) status = "Start an iOS simulator in Xcode, then refresh.";
    else status = image === null ? "Couldn’t load the simulator screen. Refresh to try again." : "Loading simulator screen…";
  }
  return <section className="mx-simulator" aria-label="Local simulator preview">
    <header className="mx-simulator-controls">
      {inventory?.status !== "unsupported" && <IconButton icon={RefreshCw} label="Refresh simulator" onClick={() => refresh.current()} />}
      {device && inventory?.status === "ready" && <>
        <LockKeyhole size={12} aria-hidden />
        <Menu label="Simulator devices" trigger={<Button tone="studio" variant="ghost" size="sm" aria-label="Simulator device">{device.name} · {device.os}</Button>}
          sections={[{ id: "devices", items: inventory.devices.map(item => ({ id: item.id, label: item.name + " · " + item.os, onSelect: () => setSelection(item.id) })) }]} />
        <span>Simulator · This Mac</span>
      </>}
    </header>
    <div className="mx-simulator-stage">
      {device && image ? <div className="mx-simulator-phone">
        <img src={image} alt={device.name + " simulator screen"} />
      </div> : <p role="status">{status}</p>}
    </div>
  </section>;
}

export function SimulatorPreview({ active, source }: { active: boolean; source: LocalSimulatorSource }) {
  return active ? <VisiblePreview source={source} /> : null;
}

/** B-14 mounts this target only inside the Electron browser-preview panel. */
export function LocalSimulatorPreview({ active }: { active: boolean }) {
  const enabled = useStudioLifecycleEnabled();
  return <SimulatorPreview active={active && enabled} source={localSource} />;
}
