import { useEffect, useRef, type ReactNode } from "react";
import type { RabbitProfile } from "@matrix-os/contracts/rabbits";
import { AutonomyControl, type RabbitAutonomyChange } from "./AutonomyControl.js";
import { RabbitAvatar } from "./RabbitAvatar.js";

/**
 * R.11 "Pixel's autonomy" (live Figma 3157:107429) as its own page: the level cards and per-action overrides, saved
 * through the human-only autonomy route like the profile editor. Back returns to the profile (no Escape: the override
 * selects are portaled popovers whose Escape would bubble here).
 */
export function AutonomyPage({ profile, onChange, onBack, notice }: {
  profile: RabbitProfile;
  /** The profile's save or conflict notice, so a refused change is visible here too. */
  notice?: ReactNode;
  onChange: (change: RabbitAutonomyChange) => void;
  onBack: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus({ preventScroll: true }); }, []);
  return (
    <div className="matrix-rabbit-profile matrix-rabbit-autonomy-page">
      <button type="button" className="matrix-rabbit-back" onClick={onBack}>Back to profile</button>
      <header className="matrix-rabbit-autonomy-head">
        <RabbitAvatar look={profile.look} size={40} />
        <h1 ref={title} tabIndex={-1}>{profile.name}’s autonomy</h1>
      </header>
      {notice}
      <AutonomyControl profile={profile} onChange={onChange} heading={false} />
    </div>
  );
}
