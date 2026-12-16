import { useEffect, useState } from "react";
import type { OfficeHomeBridge } from "../../_shared/office-ui";
import { CalendarApp } from "./ui/CalendarApp";
import { createAppRuntime, startAppStore, type HostCalendarBridge } from "./ui/connect";

/** The bridge Matrix OS injects into the app window; null in a plain browser tab. */
function hostBridge(): HostCalendarBridge {
  return typeof window === "undefined" ? null : (window as { MatrixOS?: HostCalendarBridge }).MatrixOS ?? null;
}

/** Calendar app entry: one store per window, loaded once, watching agent proposals. */
export default function App() {
  const [bridge] = useState(hostBridge);
  const [runtime] = useState(() => createAppRuntime(bridge));
  const { store, getFreeBusy } = runtime;
  useEffect(() => startAppStore(store, bridge), [store, bridge]);
  return <CalendarApp store={store} getFreeBusy={getFreeBusy} officeBridge={(bridge ?? undefined) as OfficeHomeBridge | undefined} />;
}
