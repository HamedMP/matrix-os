import { fixtureActive } from "@/platform/launch";
import { placeholderDestination } from "@/platform/placeholder-feature";
import { SwarmIcon } from "@matrix-os/studio-ui";

// SCAFFOLD PLACEHOLDER. Owner: Agents journey (J2/J3, 85 Mission control, 90 Agent states).
export default placeholderDestination({
  id: "agents", label: "Agents", icon: SwarmIcon, order: 20, frames: "J2-J4, sections 85 and 90",
  useBadge: () => fixtureActive("figma"),
});
