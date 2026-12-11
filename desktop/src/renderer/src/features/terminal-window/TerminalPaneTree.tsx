import { TerminalPaneTree as SharedTerminalPaneTree, type TerminalPaneTreeProps } from "@matrix-os/ui/terminal-pane-layout";
import { Button } from "../../design/primitives";

export { FOCUS_OUTLINE, nearestEdge, type PaneButton, type PaneInfo, type TerminalPaneTreeProps } from "@matrix-os/ui/terminal-pane-layout";

export function TerminalPaneTree(props: TerminalPaneTreeProps) {
  return <SharedTerminalPaneTree {...props} ControlButton={Button} />;
}
