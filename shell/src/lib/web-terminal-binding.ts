import { useComputerBinding, type ComputerBinding } from "@matrix-os/ui/computers";
import { getGatewayUrl } from "./gateway";

export interface HostedWebTerminalBinding extends ComputerBinding {
  readonly kind: "hosted";
  /** The document route used to resolve the selected runtime. */
  readonly documentGatewayUrl: string;
  /** The verified, explicit gateway route for this runtime. */
  readonly gatewayUrl: string;
}

export function useWebTerminalBinding(): HostedWebTerminalBinding | null {
  const state = useComputerBinding();
  if (state.status !== "bound") return null;
  const binding = state.binding;
  const documentGatewayUrl = getGatewayUrl();
  if (binding.kind !== "hosted" || binding.signal.aborted
    || !("documentGatewayUrl" in binding) || binding.documentGatewayUrl !== documentGatewayUrl
    || !("gatewayUrl" in binding) || typeof binding.gatewayUrl !== "string"
    || (documentGatewayUrl.includes("/~runtime/") && documentGatewayUrl !== binding.gatewayUrl)) return null;
  return binding as HostedWebTerminalBinding;
}

export function webTerminalInventoryKey(source: "web-studio-terminals" | "web-studio-herdr", binding?: HostedWebTerminalBinding | null) {
  return [source, binding?.gatewayUrl ?? getGatewayUrl(), binding?.generation] as const;
}
