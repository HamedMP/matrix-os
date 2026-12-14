import { SegmentedControl } from "@mos/ui/components/segmented-control";
import { Select } from "@mos/ui/components/select";
import { SettingGroup, SettingRow, SettingSection } from "@mos/ui/components/setting-row";
import { Slider } from "@mos/ui/components/slider";
import { Switch } from "@mos/ui/components/switch";
import { useSyncExternalStore } from "react";

import { interfaceStore, themeStore } from "../appearance/apply";
import { effectiveInterface, textSizes, type Motion, type TextSize } from "../appearance/interface";
import { settingAnchor } from "./pages";

const percent = (value: number) => `${Math.round(value * 100)}%`;

const densities = [
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" },
] as const;

const sizeOptions = textSizes.map((size) => ({ value: String(size), label: `${size} px` }));

const motions = [
  { value: "system", label: "System" },
  { value: "reduce", label: "On" },
  { value: "full", label: "Off" },
] as const satisfies readonly { value: Motion; label: string }[];

const anchor = (id: string) => settingAnchor("appearance", id);

export const InterfaceSection = () => {
  const preferences = useSyncExternalStore(interfaceStore.subscribe, interfaceStore.getSnapshot);
  const theme = useSyncExternalStore(themeStore.subscribe, themeStore.current);
  const effective = effectiveInterface(theme, preferences);

  return (
    <SettingSection title="Interface">
      <SettingGroup>
        <SettingRow
          id={anchor("contrast")}
          title="Contrast"
          description="Raise it if text and borders feel faint."
          control={
            <Slider
              label="Contrast"
              value={effective.contrast}
              min={0.8}
              max={1.4}
              step={0.05}
              format={percent}
              onValueChange={(contrast) => interfaceStore.set({ contrast })}
              onReset={() => interfaceStore.reset("contrast")}
              resetLabel="Use the theme’s contrast"
            />
          }
        />
        <SettingRow
          id={anchor("translucency")}
          title="Translucency"
          description="How much the sidebar, cards and menus let what is behind them show through."
          control={
            <Slider
              label="Translucency"
              value={effective.translucency}
              min={0}
              max={1}
              step={0.05}
              format={percent}
              onValueChange={(translucency) => interfaceStore.set({ translucency })}
              onReset={() => interfaceStore.reset("translucency")}
              resetLabel="Use the theme’s translucency"
            />
          }
        />
        <SettingRow
          id={anchor("density")}
          title="Density"
          description="Compact fits more rows in the sidebar and lists."
          control={
            <Select
              label="Density"
              hideLabel
              variant="chip"
              options={densities}
              value={effective.density}
              onValueChange={(density) => interfaceStore.set({ density })}
            />
          }
        />
        <SettingRow
          id={anchor("ui-font")}
          title="UI font size"
          description="Text across the app. Terminals and code keep their own size."
          control={
            <Select
              label="UI font size"
              hideLabel
              variant="chip"
              options={sizeOptions}
              value={String(preferences.textSize)}
              onValueChange={(value) => {
                const textSize = textSizes.find((size): size is TextSize => String(size) === value);
                if (textSize) interfaceStore.set({ textSize });
              }}
            />
          }
        />
        <SettingRow
          id={anchor("status-bar")}
          title="Show status bar"
          description="Computers and agent activity along the bottom edge."
          control={
            <Switch
              label="Show status bar"
              checked={preferences.statusBar}
              onCheckedChange={(statusBar) => interfaceStore.set({ statusBar })}
            />
          }
        />
        <SettingRow
          id={anchor("motion")}
          title="Reduce motion"
          description="System follows your computer’s accessibility setting."
          control={
            <span className="flex w-48">
              <SegmentedControl
                label="Reduce motion"
                segments={motions}
                value={preferences.motion}
                onValueChange={(motion) => interfaceStore.set({ motion })}
              />
            </span>
          }
        />
      </SettingGroup>
    </SettingSection>
  );
};
