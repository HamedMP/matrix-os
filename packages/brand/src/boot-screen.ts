import { bootMarkMask } from "./boot-mark.js";
import { bootGradientColors, bootScreenText, desktopFonts, palette, radii, typeScale } from "./tokens.js";

/** Shared by pre-VPS HTML and both React clients; no remote assets required. */
export const matrixBootStyles = `
.matrix-boot-screen {
  box-sizing: border-box;
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  overflow: hidden;
  margin: 0;
  background: ${palette.surfaceInverse};
  color: white;
}
.matrix-boot-mark {
  position: relative;
  overflow: hidden;
  width: min(257.811px, 60vw, 42vh);
  aspect-ratio: 257.811 / 322.432;
  transform: translateY(-5.68vh);
  -webkit-mask: url("${bootMarkMask}") center / 100% 100% no-repeat;
  mask: url("${bootMarkMask}") center / 100% 100% no-repeat;
}
.matrix-boot-mark::before {
  content: "";
  position: absolute;
  inset: 0 auto 0 -177px;
  width: calc(100% + 1427px);
  background-image: linear-gradient(90deg, ${bootGradientColors.join(", ")});
  background-size: 1250px 100%;
  animation: matrix-boot-gradient 4s linear infinite;
}
.matrix-boot-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
@keyframes matrix-boot-gradient {
  from { transform: translateX(0); }
  to { transform: translateX(-1250px); }
}
@media (prefers-reduced-motion: reduce) {
  .matrix-boot-mark::before { animation: none; }
}
`;

/**
 * A boot screen that explains a wait (a computer waking, or no capacity):
 * the mark and its message share one centered column, so the text never
 * covers the mark on short screens. Pair with `matrixBootStyles`.
 */
export const matrixBootCopyStyles = `
.matrix-boot-screen.matrix-boot-explains { overflow-y: auto; }
.matrix-boot-stack {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 24px;
  min-height: 100%;
  padding: 24px 16px;
}
.matrix-boot-stack .matrix-boot-mark {
  flex: none;
  width: min(257.811px, 60vw, 32vh);
  transform: none;
}
.matrix-boot-copy {
  max-width: 36ch;
  text-align: center;
  color: ${bootScreenText.fg};
  font-family: ${desktopFonts.sans};
}
.matrix-boot-copy h1 { margin: 0; font-size: 1.125rem; font-weight: 600; }
.matrix-boot-copy p { margin: 8px 0 0; font-size: ${typeScale.caption}; line-height: 1.5; color: ${bootScreenText.muted}; }
.matrix-boot-copy a {
  display: inline-block;
  margin-top: 16px;
  padding: 8px 16px;
  border: 1px solid ${bootScreenText.actionBorder};
  border-radius: ${radii.control};
  color: ${bootScreenText.fg};
  font-size: ${typeScale.caption};
  text-decoration: none;
}
.matrix-boot-copy a:hover { background: ${bootScreenText.actionHover}; }
`;
