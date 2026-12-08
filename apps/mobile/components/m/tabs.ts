import { BrainTabIcon, InboxTabIcon, MoreTabIcon, RabbitsTabIcon, StudioTabIcon } from "@/components/m/icons";
import type { IconData } from "@/components/ui";

/** M/Tab bar `3210:190920`: the Studio v2 tabs, in order. `route` is the tab under `app/(studio)/(tabs)/`. */
export const STUDIO_TABS = [
  { route: "studio", label: "Studio", icon: StudioTabIcon },
  { route: "inbox", label: "Inbox", icon: InboxTabIcon },
  { route: "rabbits", label: "Rabbits", icon: RabbitsTabIcon },
  { route: "brain", label: "Brain", icon: BrainTabIcon },
  { route: "more", label: "More", icon: MoreTabIcon },
] as const satisfies readonly { route: string; label: string; icon: IconData }[];

export type StudioTabRoute = (typeof STUDIO_TABS)[number]["route"];

