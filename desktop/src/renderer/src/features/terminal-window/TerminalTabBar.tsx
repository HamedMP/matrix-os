import { TerminalTabBar as SharedTerminalTabBar, type TerminalTabBarProps } from "@matrix-os/ui/terminal-pane-layout";
import { Button } from "../../design/primitives";

export type { ActiveSpaceChip, TerminalTabBarProps } from "@matrix-os/ui/terminal-pane-layout";

const standaloneHints = { allSpaces: "Ctrl+1…9 picks one", clearSpace: "Ctrl+0 shows all", overview: "⌘⇧O", newTerminal: "⌘N" };

export function TerminalTabBar(props: TerminalTabBarProps) {
  return <SharedTerminalTabBar {...props} shortcutHints={{ ...standaloneHints, ...props.shortcutHints }} ControlButton={Button} />;
}
