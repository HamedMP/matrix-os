import type { ComponentMeta } from "../meta";

export const sessionTabRowMeta = {
  component: "SessionTabRow",
  whenNotToUse: [
    {
      when: "A row that opens a computer, project or Space",
      why: "Those rows navigate and never close; a close button there would read as delete.",
      instead: "<SidebarRow>",
    },
  ],
  limits: { maxLabelChars: 40 },
  aliases: ["Tabs row", "session tab", "terminal tab row"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<SessionTabRow icon={<Terminal />} label="tests" numberHint="⌥1" closeHint="⌥W" selected onSelect={select} onClose={close} closeLabel="Close tests" onRename={rename}><SessionTabRow nested … /></SessionTabRow>',
} satisfies ComponentMeta;
