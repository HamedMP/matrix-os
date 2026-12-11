import { SpaceList as SharedSpaceList, type SpaceListProps } from "@matrix-os/ui/terminal-pane-layout";
import { DESKTOP_Z_INDEX } from "../../design/layering";

export { AllSpacesRow, defaultSpaceColor, inOrder, orderedSpaces, spaceId, type SpaceEntry, type SpaceItem } from "@matrix-os/ui/terminal-pane-layout";

export function SpaceList(props: SpaceListProps) {
  return <SharedSpaceList popoverZIndex={DESKTOP_Z_INDEX.popover} {...props} />;
}
