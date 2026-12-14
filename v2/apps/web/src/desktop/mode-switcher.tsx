import { ViewSwitcher, type View } from "@mos/ui/components/view-switcher";
import { Layers, Monitor, RefreshCw } from "lucide-react";

import { setMode, useMode, type Mode } from "../mode";

const views: readonly View<Mode>[] = [
  { value: "studio", label: "Studio", description: "Projects, tabs, terminals and agents", icon: <Layers /> },
  { value: "desktop", label: "Desktop", description: "Windows, icons and a dock", icon: <Monitor /> },
];

const footer = { icon: <RefreshCw />, text: "Open tabs stay running." };

export const ModeSwitcher = ({ trigger }: { trigger: "brand" | "chip" }) => {
  const mode = useMode();
  return (
    <ViewSwitcher
      trigger={trigger}
      heading="View"
      views={views}
      value={mode}
      onValueChange={setMode}
      shortcut="⌘⇧D"
      footer={footer}
    />
  );
};
