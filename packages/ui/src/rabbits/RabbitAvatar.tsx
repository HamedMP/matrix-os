import { useState, type CSSProperties } from "react";
import { mascotAccent, mascotBadge, resolveMascotAsset, type MascotFlatState, type MascotSurface } from "@matrix-os/brand";
import type { RabbitLook } from "@matrix-os/contracts/rabbits";
import { RabbitFlatAvatar } from "./RabbitFlatAvatar.js";

/** `Mascot/Rabbit avatar` statuses (3179:121562): None, Working, Needs you, Done, Offline. */
export type RabbitAvatarStatus = "none" | "working" | "needs_you" | "done" | "offline";

const DOT: Record<Exclude<RabbitAvatarStatus, "none">, string> = {
  working: mascotBadge.working,
  needs_you: mascotBadge.needs_you,
  done: mascotBadge.done,
  offline: mascotAccent.offlineFur,
};

function flatState(status: RabbitAvatarStatus): MascotFlatState {
  return status === "none" ? "idle" : status;
}

/**
 * FR-32 avatar: flat below 24 px; the plush head (24 px and up) with a status
 * dot when a head render shows this exact look; flat otherwise or when the
 * image fails. Width and height are fixed, so nothing shifts while loading.
 */
export function RabbitAvatar({ look, size, status = "none", surface = "dark", label }: {
  look: RabbitLook;
  size: number;
  status?: RabbitAvatarStatus;
  surface?: MascotSurface;
  label?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const asset = resolveMascotAsset(look, size);
  if (asset.kind === "flat" || asset.src === failedSrc) {
    return <RabbitFlatAvatar look={look} state={flatState(status)} size={asset.size} surface={surface} label={label} />;
  }
  const dot = Math.max(6, Math.round(asset.size / 4));
  return (
    <span className="matrix-rabbit-avatar" data-asset="head" style={{ width: asset.size, height: asset.size } as CSSProperties}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      <img src={asset.src} alt="" width={asset.size} height={asset.size} draggable={false} decoding="async"
        onError={() => setFailedSrc(asset.src)} />
      {status !== "none" ? <span className="matrix-rabbit-avatar-dot" data-status={status}
        style={{ width: dot, height: dot, "--rabbit-tone": DOT[status] } as CSSProperties} /> : null}
    </span>
  );
}
