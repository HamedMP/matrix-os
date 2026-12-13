import { useContext } from "react";
import { ComputerBindingContext, useComputerBinding, type ComputerBinding, type ComputerBindingState, type ComputerRequestInit } from "@matrix-os/ui/computers";
import { getGatewayUrl } from "./gateway";

export interface HostedWebTerminalBinding extends ComputerBinding {
  readonly kind: "hosted";
  /** The document route used to resolve the selected runtime. */
  readonly documentGatewayUrl: string;
  /** The verified, explicit gateway route for this runtime. */
  readonly gatewayUrl: string;
  /** A false predicate skips dispatch after identity and credential preflight. */
  requestWhen(path: string, init: ComputerRequestInit, canDispatch: () => boolean): Promise<Response | null>;
}

export function getWebDocumentBinding(state: ComputerBindingState): HostedWebTerminalBinding | null {
  if (state.status !== "bound") return null;
  const binding = state.binding;
  const documentGatewayUrl = getGatewayUrl();
  if (binding.kind !== "hosted" || binding.signal.aborted
    || !("documentGatewayUrl" in binding) || binding.documentGatewayUrl !== documentGatewayUrl
    || !("gatewayUrl" in binding) || typeof binding.gatewayUrl !== "string"
    || !("requestWhen" in binding) || typeof binding.requestWhen !== "function"
    || (documentGatewayUrl.includes("/~runtime/") && documentGatewayUrl !== binding.gatewayUrl)) return null;
  return binding as HostedWebTerminalBinding;
}

export function useWebTerminalBinding(): HostedWebTerminalBinding | null {
  return getWebDocumentBinding(useComputerBinding());
}

export function useWebTerminalBindingRequired(): boolean {
  return useContext(ComputerBindingContext) !== null;
}

export function webTerminalInventoryKey(source: "web-studio-terminals" | "web-studio-herdr", binding?: HostedWebTerminalBinding | null) {
  return [source, binding?.gatewayUrl ?? getGatewayUrl(), binding?.generation] as const;
}
