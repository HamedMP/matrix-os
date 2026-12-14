import { app, type WebContents } from "electron";

const holdToQuitMs = 900;
const pressAgainMs = 1500;

export const guardQuitShortcut = (contents: WebContents, showHint: () => void) => {
  let firstPressAt = 0;

  contents.on("before-input-event", (event, input) => {
    const isQuit = input.key.toLowerCase() === "q" && input.meta && !input.alt && !input.control && !input.shift;
    if (!isQuit || input.type !== "keyDown") return;
    event.preventDefault();
    const now = Date.now();
    if (input.isAutoRepeat) {
      if (now - firstPressAt >= holdToQuitMs) app.quit();
      return;
    }
    if (now - firstPressAt < pressAgainMs) {
      app.quit();
      return;
    }
    firstPressAt = now;
    showHint();
  });
};
