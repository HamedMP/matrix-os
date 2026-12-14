import { ComputerIcon, type Computer, type LibraryColor } from "@mos/contracts";
import { SettingGroup, SettingRow, SettingSection } from "@mos/ui/components/setting-row";
import { SwatchPicker } from "@mos/ui/components/swatch-picker";
import { TextField } from "@mos/ui/components/text-field";
import { useState } from "react";

import { computerIcon, computerIconKind } from "../labels";
import { colorSwatches } from "../library/icons";
import { useDispatch } from "../world";
import { NoticeLine } from "./notice";
import { settingAnchor } from "./pages";

const iconLabels: Record<ComputerIcon, string> = {
  laptop: "Laptop",
  desktop: "Desktop",
  server: "Server",
  cloud: "Cloud",
};

export const ComputerIdentity = ({ computer }: { readonly computer: Computer }) => {
  const dispatch = useDispatch();
  const [draft, setDraft] = useState(computer.name);
  const [failed, setFailed] = useState(false);
  const color = computer.color ?? "gray";

  const update = (fields: { name?: string; icon?: ComputerIcon; color?: LibraryColor }) => {
    const result = dispatch({ type: "updateComputer", id: computer.id, ...fields });
    setFailed(!result.ok);
  };

  const commitName = () => {
    const name = draft.trim();
    if (!name) setDraft(computer.name);
    else if (name !== computer.name) update({ name });
  };

  const iconSwatches = ComputerIcon.options.map((icon) => ({
    value: icon,
    label: iconLabels[icon],
    content: computerIcon({ ...computer, icon, color }),
  }));

  return (
    <SettingSection title="Identity">
      {failed ? (
        <NoticeLine
          notice={{ tone: "error", text: "Matrix could not save that change. Try again." }}
          onDismiss={() => setFailed(false)}
        />
      ) : null}
      <SettingGroup>
        <SettingRow
          id={settingAnchor("computer", "name")}
          title="Name"
          description="Shows in the sidebar, tabs and status bar."
          control={
            <span className="flex w-56">
              <TextField
                label="Name"
                hideLabel
                value={draft}
                maxLength={80}
                onValueChange={setDraft}
                onBlur={commitName}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                  if (event.key === "Escape") setDraft(computer.name);
                }}
              />
            </span>
          }
        />
        <SettingRow
          id={settingAnchor("computer", "icon")}
          title="Icon"
          description="Marks this computer in the sidebar and on tabs."
          control={
            <SwatchPicker
              label="Icon"
              swatches={iconSwatches}
              value={computerIconKind(computer)}
              onValueChange={(icon) => update({ icon })}
            />
          }
        />
        <SettingRow
          id={settingAnchor("computer", "color")}
          title="Colour"
          description="Tints the icon so you can tell computers apart."
          control={
            <SwatchPicker
              label="Colour"
              swatches={colorSwatches}
              value={color}
              onValueChange={(next) => update({ color: next })}
            />
          }
        />
      </SettingGroup>
    </SettingSection>
  );
};
