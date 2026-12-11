import { TerminalTabBar as SharedTerminalTabBar, type TerminalTabBarProps } from "@matrix-os/ui/terminal-pane-layout";
import { Button } from "../../design/primitives";

export type { ActiveSpaceChip, TerminalTabBarProps } from "@matrix-os/ui/terminal-pane-layout";

export function TerminalTabBar(props: TerminalTabBarProps) {
  return <SharedTerminalTabBar {...props} ControlButton={Button} />;
}
