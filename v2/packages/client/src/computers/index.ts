import { desktopComputers } from "./desktop.ts";
import { emptyComputers, type ComputersPort } from "./port.ts";

export { computersChannels, type DesktopComputersBridge } from "./bridge.ts";
export {
  findLiveSpace,
  harnessLabel,
  isLiveSpaceId,
  liveSpaces,
  spaceName,
  tabName,
  terminalLabel,
  terminalTree,
  terminalsByAddress,
  type LiveSpaceRef,
  type TreeRow,
} from "./live.ts";
export { withComputers } from "./overlay.ts";
export type { ComputersPort, ComputersState, LiveSnapshot } from "./port.ts";

const unavailable = () => Promise.reject(new Error("computers need the desktop app"));

export const webComputers: ComputersPort = {
  availability: "needs-desktop",
  snapshot: () => emptyComputers,
  subscribe: () => () => undefined,
  hosts: unavailable,
  join: () => "",
  forgetJoin: () => undefined,
  update: unavailable,
  remove: unavailable,
  retry: () => undefined,
  terminals: () => null,
};

let shared: ComputersPort | null = null;

export const hostComputers = (): ComputersPort => {
  const bridge = typeof window === "undefined" ? undefined : window.matrixDesktop?.computers;
  if (!bridge) return webComputers;
  shared ??= desktopComputers(bridge);
  return shared;
};
