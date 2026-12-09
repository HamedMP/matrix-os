import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { IconButton } from "@matrix-os/ui/studio";
import type { LocalSimulatorSource } from "../../../../shared/local-simulator-ipc";
import { invoke } from "../../lib/operator";
import { useStudioLifecycleEnabled } from "../settings/studio-lifecycle-flag";
import "./local-simulator.css";

const localSource: LocalSimulatorSource = {
  list: () => invoke("devices:simulator-list", {}),
  capture: deviceId => invoke("devices:simulator-capture", { deviceId }),
};

function VisiblePreview({ source }: { source: LocalSimulatorSource }) {
  const [loaded, setLoaded] = useState<{ revision: number; inventory: Awaited<ReturnType<LocalSimulatorSource["list"]>> }>();
  const [selection, setSelection] = useState("");
  const [revision, setRevision] = useState(0);
  const [frame, setFrame] = useState<{ id: string; revision: number; image: string | null }>();
  const inventory = loaded?.revision === revision ? loaded.inventory : undefined;
  const device = inventory?.status === "ready"
    ? inventory.devices.find(item => item.id === selection) ?? inventory.devices[0]
    : undefined;
  const id = device?.id;

  useEffect(() => {
    let current = true;
    void source.list().then(inventory => { if (current) setLoaded({ revision, inventory }); }, () => {
      if (current) setLoaded({ revision, inventory: { status: "unavailable" } });
    });
    return () => { current = false; };
  }, [source, revision]);

  useEffect(() => {
    if (!id) return;
    let current = true;
    void source.capture(id).then(result => {
      if (current) setFrame({ id, revision, image: result.status === "ready" ? result.image : null });
    }, () => { if (current) setFrame({ id, revision, image: null }); });
    return () => { current = false; };
  }, [id, source, revision]);

  const image = frame?.id === id && frame?.revision === revision ? frame.image : undefined;
  let status = "Loading simulators…";
  if (inventory?.status === "unsupported") status = "iOS Simulator requires a Mac with Xcode.";
  else if (inventory?.status === "busy") status = "Simulator is busy. Refresh to try again.";
  else if (inventory?.status === "unavailable") status = "Simulator is unavailable. Open Xcode and refresh.";
  else if (inventory?.status === "ready") {
    if (!device) status = "Start an iOS simulator in Xcode, then refresh.";
    else status = image === null ? "Couldn’t load the simulator screen. Refresh to try again." : "Loading simulator screen…";
  }
  return <section className="mx-simulator" aria-label="Local simulator preview">
    <div className="mx-simulator-controls">
        {device && inventory?.status === "ready" ? <select aria-label="Simulator device" value={device.id} onChange={event => setSelection(event.target.value)}>
          {inventory.devices.map(item => <option key={item.id} value={item.id}>{item.name} · {item.os}</option>)}
        </select> : null}
      {inventory?.status !== "unsupported" && <IconButton icon={RefreshCw} label="Refresh simulator" onClick={() => setRevision(n => n + 1)} />}
    </div>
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
