import type { ComponentMeta } from "../meta";

export const settingRowMeta = {
  component: "SettingRow",
  whenNotToUse: [
    {
      when: "A field inside a form that is saved with a button",
      why: "Setting rows apply the moment their control changes; a form row waits for submit.",
      instead: "<TextField> or <Checkbox> inside a <form>",
    },
    {
      when: "A list of places, sessions or results",
      why: "Setting rows hold a title, a one-line description and one control; lists navigate.",
      instead: "<ListRow> or <SidebarRow>",
    },
  ],
  limits: { maxLabelChars: 48 },
  aliases: ["SettingGroup", "SettingSection", "settings row", "preference row"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<SettingSection title="Interface"><SettingGroup><SettingRow title="Show status bar" description="Computers and agent activity along the bottom edge." control={<Switch label="Show status bar" checked={on} onCheckedChange={setOn} />} /></SettingGroup></SettingSection>',
} satisfies ComponentMeta;
