import type { CSSProperties } from "react";
import { rabbitMarkSvg } from "@matrix-os/brand/marks";

// swarm-stub: `Mascot/Rabbit flat` from WS-6 (`resolveMascotAsset`). Until it lands the
// glyph is the canonical brand rabbit, masked so it paints in the current text color
// (Forest on light, Sentinel on dark, from the surrounding theme tokens).
const RABBIT_MASK = `url("data:image/svg+xml,${encodeURIComponent(rabbitMarkSvg("matrix-rabbit"))}")`;

export function RabbitGlyph({ size = 16, className }: { size?: number; className?: string }) {
  const style: CSSProperties = {
    width: Math.round(size * (510 / 660)), height: size, display: "inline-block", flexShrink: 0,
    backgroundColor: "currentColor", maskImage: RABBIT_MASK, WebkitMaskImage: RABBIT_MASK,
    maskRepeat: "no-repeat", WebkitMaskRepeat: "no-repeat", maskSize: "contain", WebkitMaskSize: "contain", maskPosition: "center", WebkitMaskPosition: "center",
  };
  return <span aria-hidden="true" data-testid="rabbit-glyph" className={className} style={style} />;
}
