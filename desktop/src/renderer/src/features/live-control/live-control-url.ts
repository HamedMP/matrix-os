/** The Live Control socket for the selected computer. Electron main adds the credential; this URL never carries one. */
export function buildLiveControlWsUrl(platformHost: string, runtimeSlot: string): string {
  const base = platformHost.replace(/\/+$/, "").replace(/^http/, "ws");
  const url = `${base}/ws/live-control`;
  return runtimeSlot === "primary" ? url : `${url}?runtime=${encodeURIComponent(runtimeSlot)}`;
}
