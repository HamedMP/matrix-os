// Settings › Workspace › Terminal on Electron (Figma 19.1–19.3; spec 2772 B2): the shared terminal settings page
// over the account appearance document, the same page Web shows.
import { useMemo } from "react";
import { TerminalSettingsPage } from "@matrix-os/ui/terminal-appearance";
import "@matrix-os/ui/terminal-appearance.css";
import { useAppearance } from "../../../stores/appearance";
import { useConnection } from "../../../stores/connection";
import { desktopAppearanceRequest } from "../../terminal/desktop-account-appearance";

export default function TerminalSettingsSection() {
  const api = useConnection((state) => state.api);
  const mode = useAppearance((state) => state.resolvedMode);
  const request = useMemo(() => (api ? desktopAppearanceRequest(api) : null), [api]);
  if (!request) return <p role="status">Sign in to change terminal settings.</p>;
  return <TerminalSettingsPage request={request} mode={() => (mode === "light" ? "light" : "dark")} />;
}
