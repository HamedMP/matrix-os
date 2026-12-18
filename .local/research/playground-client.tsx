// Browser side of the local Live Control playground. Not committed.
// It mounts the real shared bar, target picker and settings panel from packages/ui.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { LiveControl, LiveControlSettingsConflict, LiveControlSettingsPanel, LiveControlTargetPicker, createLiveControlMic, type LiveControlClientScreen, type LiveControlSettingsClient } from "../../packages/ui/src/live-control/index.js";

const mic = createLiveControlMic({ workletUrl: "/audio-worklet-processor.js" });
const settingsClient: LiveControlSettingsClient = {
  load: async (signal) => (await fetch("/api/live-control/settings", { signal })).json(),
  save: async (settings, signal) => {
    const response = await fetch("/api/live-control/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(settings), signal });
    if (response.status === 409) throw new LiveControlSettingsConflict();
    if (!response.ok) throw new Error("save failed");
    return response.json();
  },
};
const mac = async (op: string, body: unknown = {}) => (await fetch(`/mac/${op}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
type MacApp = { id: number; name: string };

function Playground() {
  const [status, setStatus] = useState({ supported: false, accessibility: false });
  const [apps, setApps] = useState<MacApp[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [askPermission, setAskPermission] = useState(false);
  async function refresh(): Promise<boolean> {
    const next = await mac("status");
    setStatus(next);
    if (next.supported) setApps((await mac("apps")).apps ?? []);
    if (next.accessibility) setAskPermission(false);
    return next.accessibility === true;
  }
  useEffect(() => { void refresh(); }, []);
  const selected = apps.find((app) => app.id === selectedId) ?? null;
  const screen: LiveControlClientScreen | undefined = selected && status.accessibility ? {
    label: selected.name,
    observe: () => mac("observe", { appId: selected.id }),
    execute: (input) => mac("execute", { appId: selected.id, ...input }),
  } : undefined;
  const picker = status.supported ? (
    <LiveControlTargetPicker value={selected ? `app:${selected.id}` : "matrix_browser"} onOpen={() => { void refresh(); }}
      targets={[{ value: "matrix_browser", label: "Matrix Browser" }, ...apps.map((app) => ({ value: `app:${app.id}`, label: `${app.name} on this Mac` }))]}
      onChange={(value) => {
        if (!value.startsWith("app:")) { setSelectedId(null); setAskPermission(false); return; }
        void refresh().then((allowed) => { setSelectedId(allowed ? Number(value.slice(4)) : null); setAskPermission(!allowed); });
      }}
      notice={askPermission ? { text: "To control apps on this Mac, allow your terminal app under Accessibility in System Settings, then pick the app again.", action: "Open System Settings", onAction: () => { void mac("open-settings"); } } : undefined} />
  ) : undefined;
  return (
    <main className="pg">
      <h1>Live Control playground</h1>
      <p>This page runs the real Live Control bar against the real session code on this machine. The Chrome window that opened next to it is the Matrix Browser stand-in.</p>
      <ol>
        <li>Click <strong>Live Control</strong> at the top of this page.</li>
        <li>Type <code>open http://127.0.0.1:8730/invoices</code>, then try: <em>add a task called Buy milk</em>, <em>tick Write spec</em>, <em>send the report to the team</em>.</li>
        <li>Click the microphone to talk instead of typing. Press Esc twice to stop an action.</li>
        <li>To drive a Mac app instead, close the bar, pick the app in the list next to the launcher, then start again.</li>
      </ol>
      <h2>Settings</h2>
      <LiveControlSettingsPanel client={settingsClient} />
      <LiveControl zIndex={50} launcherExtra={picker}
        loadCapabilities={async (signal) => (await fetch("/api/live-control/capabilities", { signal })).json()}
        ports={{ openSocket: async () => new WebSocket(`ws://${location.host}/ws/live-control`), mic, runShellAction: () => false, screen }} />
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Playground />);
