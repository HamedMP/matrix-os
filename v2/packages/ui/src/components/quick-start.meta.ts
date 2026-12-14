import type { ComponentMeta } from "../meta";

export const quickStartMeta = {
  component: "QuickStart",
  whenNotToUse: [
    {
      when: "An action inside a page or form",
      why: "Quick starts are the sidebar's footer strip: they start new work wherever you are.",
      instead: "<Button>",
    },
  ],
  limits: { maxLabelChars: 16 },
  aliases: ["quickStarts", "New chat / New terminal strip"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<QuickStarts label="Start here"><QuickStart icon={<MessageSquare />} label="New chat" keys="⌘N" onClick={chat} /><QuickStart icon={<SquareTerminal />} label="New terminal" keys="⌘T" onClick={terminal} /></QuickStarts>',
} satisfies ComponentMeta;
