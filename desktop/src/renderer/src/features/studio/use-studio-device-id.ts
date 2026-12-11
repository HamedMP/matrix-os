import { useEffect, useState } from "react";
import { invoke } from "../../lib/operator";

const LEGACY_KEY = "matrix.studio.deviceKey";

function legacyDeviceId(): string | undefined {
  try {
    const saved = window.localStorage.getItem(LEGACY_KEY);
    return /^device:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(saved ?? "")
      ? saved?.slice("device:".length) : undefined;
  } catch (error: unknown) {
    console.warn("[studio-device] legacy identity unreadable", error instanceof Error ? error.name : "UnknownError");
    return undefined;
  }
}

export function useStudioDeviceId(): string | undefined {
  const [deviceId, setDeviceId] = useState<string>();
  useEffect(() => {
    let active = true;
    void invoke("studio:device-id", { legacyDeviceId: legacyDeviceId() }).then((result) => {
      if (active) setDeviceId(result.deviceId);
    }).catch((error: unknown) => {
      console.warn("[studio-device] identity unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { active = false; };
  }, []);
  return deviceId;
}
