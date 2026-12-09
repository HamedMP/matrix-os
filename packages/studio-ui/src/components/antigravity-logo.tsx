import type { CSSProperties } from "react";
import mask from "../assets/logos/antigravity/c7476.svg";
import base from "../assets/logos/antigravity/15d7b.svg";
import p1 from "../assets/logos/antigravity/9e84c.svg";
import p2 from "../assets/logos/antigravity/89e46.svg";
import p3 from "../assets/logos/antigravity/c471f.svg";
import p4 from "../assets/logos/antigravity/26cbe.svg";
import p5 from "../assets/logos/antigravity/337e3.svg";
import p6 from "../assets/logos/antigravity/a155b.svg";
import p7 from "../assets/logos/antigravity/b82cd.svg";
import p8 from "../assets/logos/antigravity/a3a09.svg";
import p9 from "../assets/logos/antigravity/db2c7.svg";
import p10 from "../assets/logos/antigravity/43308.svg";

// logo/antigravity (Figma 3110:916): the "A" arch filled with blurred colour blobs masked to the arch.
// Geometry copied from the Figma component at its 12px size.
const PIECES: Array<[src: string, inset: string, maskPosition: string, inner: string]> = [
  [p1, "-28.3% 39.36% 77.48% 2.8%", "0.727px 4.756px", "-9.66% -9.13% -9.66% -9.14%"],
  [p2, "-7.36% -26.27% 36.95% 54.9%", "-5.525px 2.243px", "-44.44% -43.97%"],
  [p3, "-5.86% 49.62% 25.5% -42.4%", "6.15px 2.063px", "-28.35% -26.11%"],
  [p4, "-8.89% 49.37% 20.04% -38.31%", "5.659px 2.426px", "-21.01% -21.02% -21.01% -21.01%"],
  [p5, "62.61% -3.5% -31.1% 36.61%", "-3.33px -6.153px", "-35.81% -36.42%"],
  [p6, "-50.66% 4.7% 61.31% 4.12%", "0.568px 7.439px", "-18.07% -18.03%"],
  [p7, "30.65% 1.17% -42.37% -8.03%", "2.026px -2.318px", "-21.8% -22.79%"],
  [p8, "31.67% -9.76% 28.96% 66.8%", "-6.954px -2.441px", "-55.35% -50.73%"],
  [p9, "-30.47% -38.28% 36.27% 35.2%", "-3.161px 5.016px", "-4.93% -6.05%"],
  [p10, "-4.55% 60.09% 50.72% -3.29%", "1.457px 1.905px", "-33.77% -38.58%"],
];

export function AntigravityLogo({ size = 12 }: { size?: number }) {
  const scale = size / 12;
  return (
    <span aria-hidden className="relative inline-block shrink-0 overflow-hidden" style={{ width: size, height: size }}>
      <span className="absolute top-0 left-0 block overflow-hidden" style={{ width: 12, height: 12, transform: scale === 1 ? undefined : `scale(${scale})`, transformOrigin: "0 0" }}>
        <span className="absolute block" style={{ inset: "11.33% 8.39% 12.43% 8.86%" }}>
          <img alt="" src={base} className="block size-full max-w-none" />
        </span>
        {PIECES.map(([src, inset, maskPosition, inner]) => {
          const style: CSSProperties = {
            inset,
            maskImage: `url("${mask}")`,
            maskMode: "alpha",
            maskComposite: "intersect",
            maskRepeat: "no-repeat",
            maskPosition,
            maskSize: "9.931px 9.149px",
          };
          return (
            <span key={src} className="absolute block" style={style}>
              <span className="absolute block" style={{ inset: inner }}>
                <img alt="" src={src} className="block size-full max-w-none" />
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}
