import { useUi } from "../../stores/ui";
import IntegrationsSettingsSection from "./IntegrationsSettingsSection";

/**
 * Electron Desktop · Connect Apps with D29's preselected service: an app
 * opened settings://integrations?connect=<service> (WS-9 routes it into
 * useUi.requestedSettingsConnect). The section shows and focuses that
 * service once, then the request is cleared.
 */
export default function ConnectAppsSection({ active = true, studio = false }: { active?: boolean; studio?: boolean }) {
  const connect = useUi((state) => state.requestedSettingsConnect);
  const clearConnect = useUi((state) => state.clearRequestedSettingsConnect);
  return <IntegrationsSettingsSection studio={studio} active={active} preselectService={connect} onPreselectShown={clearConnect} />;
}
