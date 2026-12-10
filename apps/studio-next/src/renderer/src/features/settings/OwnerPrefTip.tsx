import { InfoTip } from "@matrix-os/studio-ui";
import { DEVICE_ONLY_TIP, type OwnerMode } from "./data/owner-prefs";

/** "i" beside a section whose settings Main can't keep for this sign-in: they still work, on this device. */
export function OwnerPrefTip({ mode, label = "Saved on this device" }: { mode: OwnerMode; label?: string }) {
  return mode === "device" ? <InfoTip label={label}>{DEVICE_ONLY_TIP}</InfoTip> : null;
}
