import { useCallback, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SidebarHerdrInventory } from "@matrix-os/ui/studio";
import { webTerminalInventoryKey, type HostedWebTerminalBinding } from "@/lib/web-terminal-binding";
import { requestWebTerminalClose, useWebEndTerminalRequest, type WebTerminalCloseTarget } from "./web-end-terminal";
import type { WebTerminalSession } from "./web-studio-terminals";

export const WEB_TERMINAL_ENDED = "matrix:studio-terminal-ended";

export interface WebTerminalEndedDetail {
  terminalRef: string;
  incarnation: string;
  generation: number;
  gatewayUrl: string;
  documentGatewayUrl: string;
}

export function useWebTerminalClose(binding: HostedWebTerminalBinding | null) {
  const cache = useQueryClient();
  useEffect(() => () => {
    const store = useWebEndTerminalRequest.getState();
    if (binding && store.pending?.generation === binding.generation) store.clear();
  }, [binding]);
  return useCallback((target: WebTerminalCloseTarget, revealPane?: () => void) => {
    const ownerKey = webTerminalInventoryKey("web-studio-terminals", binding);
    const herdrKey = webTerminalInventoryKey("web-studio-herdr", binding);
    const matches = (id: string, incarnation?: string) => id === target.terminalRef && incarnation === target.incarnation;
    return requestWebTerminalClose(binding, target, () => {
      if (!binding || !target.incarnation) return;
      // Cancel earlier lists before removing the acknowledged exact incarnation.
      void cache.cancelQueries({ queryKey: ownerKey, exact: true });
      void cache.cancelQueries({ queryKey: herdrKey, exact: true });
      const sessions = cache.getQueryData<WebTerminalSession[]>(ownerKey);
      const imported = cache.getQueryData<SidebarHerdrInventory>(herdrKey);
      cache.setQueryData<WebTerminalSession[]>(ownerKey, sessions?.filter((item) => !matches(item.name, item.incarnation)));
      if (imported) cache.setQueryData(herdrKey, { ...imported, terminals: imported.terminals.filter((item) => !matches(item.id, item.incarnation)) });
      const replacement = sessions?.some((item) => item.name === target.terminalRef && !matches(item.name, item.incarnation))
        || imported?.terminals.some((item) => item.id === target.terminalRef && !matches(item.id, item.incarnation));
      if (replacement) return;
      window.dispatchEvent(new CustomEvent<WebTerminalEndedDetail>(WEB_TERMINAL_ENDED, {
        detail: { terminalRef: target.terminalRef, incarnation: target.incarnation, generation: binding.generation,
          gatewayUrl: binding.gatewayUrl, documentGatewayUrl: binding.documentGatewayUrl },
      }));
    }, revealPane);
  }, [binding, cache]);
}
