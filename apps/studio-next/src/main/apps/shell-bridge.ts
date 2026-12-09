// The one place studio-next reuses Web Desktop code: the `window.MatrixOS` app bridge. These
// modules are pure (no DOM, no React): the bridge script source, the bridge URL allowlist, the
// trusted app-identity binding and the bounded reply readers. Reusing them keeps the Electron
// host's bridge identical to the web shell's, security review included.
export { buildBridgeScript } from "../../../../../shell/src/lib/os-bridge";
export { prepareBridgeFetchRequest } from "../../../../../shell/src/components/app-viewer-bridge-request";
export { appBridgeTimeoutMs, readAppBridgeResponse } from "../../../../../shell/src/components/app-capability-request";
