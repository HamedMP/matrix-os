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
    '<SessionTabRow icon={<SquareTerminal />} label="tests" meta={<MachineChip name="This computer" icon={<Laptop />} status="done" />} selected onSelect={select} onClose={close} closeLabel="Close tests" />',
} satisfies ComponentMeta;
