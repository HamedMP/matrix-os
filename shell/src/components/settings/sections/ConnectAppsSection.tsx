"use client";

import { useSettingsLinkRequests } from "@/stores/settings-link-requests";
import { IntegrationsSection } from "./IntegrationsSection";

/**
 * Web Desktop and Web Canvas · Connect Apps with D29's preselected service:
 * an app opened settings://integrations?connect=<service> (WS-9 routes it into
 * useSettingsLinkRequests). The section shows and focuses that service once,
 * then the request is cleared so reopening Settings is ordinary.
 */
export function ConnectAppsSection(props: {
  active?: boolean;
  studio?: boolean;
  onOpenGithubDisconnectTerminal?: (sessionId: string) => void;
}) {
  const connect = useSettingsLinkRequests((state) => state.connect);
  const clearConnect = useSettingsLinkRequests((state) => state.clearConnect);
  return <IntegrationsSection {...props} preselectService={connect} onPreselectShown={clearConnect} />;
}
