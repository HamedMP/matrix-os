import { matrixBootStyles } from "@matrix-os/brand/boot-screen";
import { RUNTIME_WAKE_MESSAGES } from "@matrix-os/contracts/runtime-lifecycle";

interface BootPageCopy {
  title: string;
  detail: string;
  /** Seconds before the page checks again. */
  refreshSeconds: number;
  /**
   * On-demand states the owner must read: a free computer waking, or no room
   * to wake it. Booting and restoring keep the logo-only design.
   */
  visible?: boolean;
  /** Offer a manual retry next to the automatic one. */
  retry?: boolean;
}

/**
 * `waking` and `busy` come from an on-demand (metal) computer: a free computer
 * wakes in seconds, so the page says so and checks back sooner (spec 2691, ENG-520).
 */
function bootPageCopy(status: string): BootPageCopy {
  switch (status) {
    case "recovering":
      return {
        title: "Restoring Matrix OS",
        detail: "Matrix is restoring your workspace and will bring you back automatically.",
        refreshSeconds: 8,
      };
    case "waking":
      return {
        title: "Waking your Matrix computer",
        detail: "Matrix is waking your computer. It opens in a few seconds.",
        refreshSeconds: 3,
        visible: true,
      };
    case "busy":
      return {
        title: "Matrix is at capacity",
        detail: RUNTIME_WAKE_MESSAGES.runtime_busy,
        refreshSeconds: 8,
        visible: true,
        retry: true,
      };
    default:
      return {
        title: "Booting Matrix OS",
        detail: "Matrix is preparing your cloud computer. This usually takes a couple of minutes.",
        refreshSeconds: 8,
      };
  }
}

const BOOT_COPY_STYLES = `
.matrix-boot-copy {
  position: absolute;
  left: 16px;
  right: 16px;
  bottom: max(12vh, 48px);
  text-align: center;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
.matrix-boot-copy h1 { margin: 0; font-size: 18px; font-weight: 600; }
.matrix-boot-copy p { margin: 8px auto 0; max-width: 36ch; font-size: 14px; line-height: 1.5; color: rgba(255, 255, 255, 0.72); }
.matrix-boot-copy a { display: inline-block; margin-top: 16px; padding: 8px 16px; border: 1px solid rgba(255, 255, 255, 0.35); border-radius: 8px; color: white; font-size: 14px; text-decoration: none; }
.matrix-boot-copy a:hover { background: rgba(255, 255, 255, 0.08); }
`;

/** Platform-only fallback: the computer cannot serve its own shell yet. */
export function getVpsBootPage(input: { status: string }): string {
  const { title, detail, refreshSeconds, visible, retry } = bootPageCopy(input.status);
  // An empty href reloads this same address, which is the retry; no script needed.
  const copy = visible
    ? `<div class="matrix-boot-copy">
      <h1>${title}</h1>
      <p>${detail}</p>${retry ? '\n      <a href="">Try again</a>' : ""}
    </div>`
    : `<h1 class="matrix-boot-sr-only">${title}</h1>
    <p class="matrix-boot-sr-only">${detail}</p>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="refresh" content="${refreshSeconds}">
  <title>${title}</title>
  <style>${matrixBootStyles}${visible ? BOOT_COPY_STYLES : ""}</style>
</head>
<body>
  <main class="matrix-boot-screen" role="status" aria-live="polite" aria-label="${title}">
    <div class="matrix-boot-mark" role="img" aria-label="Matrix OS logo"></div>
    ${copy}
  </main>
</body>
</html>`;
}
