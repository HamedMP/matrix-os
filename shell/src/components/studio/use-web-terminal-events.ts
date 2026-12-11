import { useEffect } from "react";
import { EMPTY_TERMINAL_EVENTS_STATE } from "@matrix-os/ui/terminal-agents";
import { getGatewayUrl } from "@/lib/gateway";
import type { HostedWebTerminalBinding } from "@/lib/web-terminal-binding";
import { useTerminalAgentEvents } from "@/stores/terminal-agent-events";

export function webTerminalEventsMatch(binding: HostedWebTerminalBinding, state: ReturnType<typeof useTerminalAgentEvents.getState>): boolean {
  return !binding.signal.aborted && getGatewayUrl() === binding.documentGatewayUrl && state.connected
    && state.connectedBindingGeneration === binding.generation && state.connectedGatewayUrl === binding.gatewayUrl;
}

export function useWebTerminalEvents(binding: HostedWebTerminalBinding | null, bindingRequired = false) {
  const retain = useTerminalAgentEvents((state) => state.retain);
  useEffect(() => (binding || !bindingRequired ? retain(binding) : undefined), [retain, binding, bindingRequired]);
  return useTerminalAgentEvents((state) => (
    (binding ? webTerminalEventsMatch(binding, state) : !bindingRequired && state.connectedBindingGeneration === null)
      ? state.tabs : EMPTY_TERMINAL_EVENTS_STATE.tabs
  ));
}
