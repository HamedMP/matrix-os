import { app, type WebContents } from "electron";

const holdToQuitMs = 900;
const pressAgainMs = 1500;

export const guardQuitShortcut = (contents: WebContents, showHint: () => void) => {
  let firstPressAt = 0;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelHold = () => {
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = undefined;
  };

  contents.on("before-input-event", (event, input) => {
    const isQuit = input.key.toLowerCase() === "q" && input.meta && !input.alt && !input.control && !input.shift;
    if (!isQuit) return;
    event.preventDefault();
    if (input.type === "keyUp") {
      cancelHold();
      return;
    }
    if (input.isAutoRepeat) return;
    const now = Date.now();
    if (now - firstPressAt < pressAgainMs) {
      cancelHold();
      app.quit();
      return;
    }
    firstPressAt = now;
    showHint();
    cancelHold();
    holdTimer = setTimeout(() => app.quit(), holdToQuitMs);
  });
  contents.once("destroyed", cancelHold);
};
