import type { LinkStatus, TerminalFacts } from "@mos/contracts";

import { desktopTerminals } from "./desktop.ts";
import { TerminalsError, type TerminalsPort } from "./port.ts";

const unavailable: LinkStatus = { state: "unavailable", computerId: null, core: null };
const noFacts: readonly TerminalFacts[] = [];

export const webTerminals: TerminalsPort = {
  availability: "needs-desktop",
  status: () => unavailable,
  facts: () => noFacts,
  subscribe: () => () => undefined,
  start: () => Promise.reject(new TerminalsError("unavailable")),
  saveImage: () => Promise.reject(new TerminalsError("unavailable")),
  rename: () => Promise.reject(new TerminalsError("unavailable")),
  end: () => Promise.reject(new TerminalsError("unavailable")),
  attach: (_params, handlers) => {
    queueMicrotask(() => handlers.onFailed("unavailable"));
    return {
      write: () => undefined,
      resize: () => undefined,
      focus: () => undefined,
      facts: () => undefined,
      detach: () => undefined,
    };
  },
  retry: () => undefined,
  quit: () => undefined,
};

let shared: TerminalsPort | null = null;

export const hostTerminals = (): TerminalsPort => {
  const bridge = typeof window === "undefined" ? undefined : window.matrixDesktop?.terminal;
  if (!bridge) return webTerminals;
  shared ??= desktopTerminals(bridge);
  return shared;
};
