import { composeFlatRabbit, type MascotFlatState, type MascotSurface } from "@matrix-os/brand";
import type { RabbitLook } from "@matrix-os/contracts/rabbits";

/** Mascot/Rabbit flat (76-C) drawn from the brand part library. Fixed size: no layout shift. */
export function RabbitFlatAvatar({ look, state = "idle", size = 24, surface = "dark", label }: {
  look: RabbitLook;
  state?: MascotFlatState;
  size?: number;
  surface?: MascotSurface;
  /** Accessible name; omit when a visible name sits next to the avatar. */
  label?: string;
}) {
  const composed = composeFlatRabbit(look, state, surface);
  const a11y = label ? { role: "img" as const, "aria-label": label } : { "aria-hidden": true as const };
  return (
    <svg className="matrix-rabbit-flat" width={size} height={size} viewBox={composed.viewBox} overflow="visible" data-rabbit-state={state} {...a11y}>
      {composed.chip ? <rect width="48" height="48" rx="12" fill={composed.chip} /> : null}
      <g transform={composed.chip ? "translate(4.8 4.8) scale(0.8)" : undefined}>
        {composed.shapes.map((shape, index) => {
          switch (shape.kind) {
            case "circle":
              return <circle key={index} cx={shape.cx} cy={shape.cy} r={shape.r} fill={shape.fill} stroke={shape.stroke} strokeWidth={shape.strokeWidth} />;
            case "ellipse":
              return <ellipse key={index} cx={shape.cx} cy={shape.cy} rx={shape.rx} ry={shape.ry} fill={shape.fill} />;
            case "path":
              return <path key={index} d={shape.d} fill={shape.fill ?? "none"} fillOpacity={shape.fillOpacity} stroke={shape.stroke}
                strokeWidth={shape.strokeWidth} strokeLinecap={shape.stroke ? "round" : undefined} />;
            default: {
              const unreachable: never = shape;
              return unreachable;
            }
          }
        })}
      </g>
    </svg>
  );
}
