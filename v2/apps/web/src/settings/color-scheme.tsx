import type { ThemePreference } from "@mos/client/host";
import { ChoiceCards } from "@mos/ui/components/choice-cards";
import { SettingSection } from "@mos/ui/components/setting-row";

import { setThemePreference, useThemePreference } from "../theme";
import { settingAnchor } from "./pages";

const WindowPreview = ({ mode }: { mode: "light" | "dark" }) => (
  <span className={mode}>
    <span className="flex h-20 gap-1.5 bg-chrome p-1.5" aria-hidden="true">
      <span className="flex w-1/4 flex-col gap-1 pt-1">
        <span className="h-1.5 w-3/4 rounded-full bg-sidebar-selected" />
        <span className="h-1.5 w-1/2 rounded-full bg-sidebar-selected" />
      </span>
      <span className="flex flex-1 flex-col gap-1 rounded-sm border border-border bg-background p-1.5">
        <span className="h-1.5 w-1/2 rounded-full bg-muted-foreground/40" />
        <span className="h-1.5 w-3/4 rounded-full bg-muted-foreground/20" />
      </span>
    </span>
  </span>
);

const SystemPreview = () => (
  <span className="grid grid-cols-2">
    <WindowPreview mode="light" />
    <WindowPreview mode="dark" />
  </span>
);

const schemes = [
  { value: "system", label: "System", preview: <SystemPreview /> },
  { value: "light", label: "Light", preview: <WindowPreview mode="light" /> },
  { value: "dark", label: "Dark", preview: <WindowPreview mode="dark" /> },
] as const satisfies readonly { value: ThemePreference; label: string; preview: unknown }[];

export const ColorScheme = () => {
  const scheme = useThemePreference();
  return (
    <SettingSection
      id={settingAnchor("appearance", "color-scheme")}
      title="Color scheme"
      description="System follows your computer’s light and dark setting."
    >
      <div className="max-w-xl">
        <ChoiceCards label="Color scheme" choices={schemes} value={scheme} onValueChange={setThemePreference} />
      </div>
    </SettingSection>
  );
};
