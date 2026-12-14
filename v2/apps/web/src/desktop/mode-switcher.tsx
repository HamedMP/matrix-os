import { ViewSwitcher, type View } from "@mos/ui/components/view-switcher";
import { LayoutGrid, Monitor } from "lucide-react";

import { setMode, useMode, type Mode } from "../mode";

const views: readonly View<Mode>[] = [
  { value: "studio", label: "Studio", description: "Projects, terminals and chats", icon: <LayoutGrid /> },
  { value: "desktop", label: "Desktop", description: "Windows and dock", icon: <Monitor /> },
];

export const ModeSwitcher = ({ trigger }: { trigger: "brand" | "chip" }) => {
  const mode = useMode();
  return (
    <ViewSwitcher
      trigger={trigger}
      heading="Built-in"
      views={views}
      value={mode}
      onValueChange={setMode}
      shortcut="⌘⇧D"
    />
  );
};
