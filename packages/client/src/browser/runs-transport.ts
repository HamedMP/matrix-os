import type { AppOsOutput } from "@matrix-os/contracts/app-os";
import type { GatewayCallName } from "../namespaces.js";
import type { CallOptions } from "../transport.js";
import type { BrowserRunsClient } from "./runs-client.js";

/** What the adapter needs from a computer client: its validated, projected `call`. */
export interface BrowserRunsCaller {
  call<N extends GatewayCallName>(name: N, input?: unknown, options?: CallOptions): Promise<AppOsOutput<N>>;
}

/**
 * The transport-backed `BrowserRunsClient` over a Matrix client's current gateway (`client.call`) or a
 * named computer (`client.computer(slot)`), for the `browser.*` operations in the WS-2 registry.
 * `callOperation` validates inputs and projects outputs through the same contracts.
 */
export function browserRunsClientFor(computer: BrowserRunsCaller): BrowserRunsClient {
  return {
    list: (input, options) => computer.call("browser.runs.list", input, options),
    get: (input, options) => computer.call("browser.runs.get", input, options),
    steps: (input, options) => computer.call("browser.runs.steps", input, options),
    stop: (input, options) => computer.call("browser.runs.stop", input, options),
    takeControl: (input, options) => computer.call("browser.runs.takeControl", input, options),
    handBack: (input, options) => computer.call("browser.runs.handBack", input, options),
    decide: (input, options) => computer.call("browser.runs.decide", input, options),
    openStream: (input, options) => computer.call("browser.stream.open", input, options),
    settings: {
      get: (options) => computer.call("browser.settings.get", {}, options),
      set: (input, options) => computer.call("browser.settings.set", input, options),
    },
    agentAccess: {
      get: (input, options) => computer.call("browser.agentAccess.get", input, options),
      set: (input, options) => computer.call("browser.agentAccess.set", input, options),
      list: (options) => computer.call("browser.agentAccess.list", {}, options),
      setMode: (input, options) => computer.call("browser.agentAccess.setMode", input, options),
    },
    preapprovals: {
      list: (options) => computer.call("browser.preapprovals.list", {}, options),
      revoke: (input, options) => computer.call("browser.preapprovals.revoke", input, options),
    },
  };
}
