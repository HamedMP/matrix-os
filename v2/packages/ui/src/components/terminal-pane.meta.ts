import type { ComponentMeta } from "../meta";

export const terminalPaneMeta = {
  component: "TerminalPane",
  whenNotToUse: [
    {
      when: "Showing a terminal's output read-only inside a card or list",
      why: "The pane carries split, zoom and close actions that only make sense in the terminal workspace.",
      instead: "a mono text block in a <Card>",
    },
    {
      when: "Framing a chat, file or app view",
      why: "The header is built for a terminal: mono title, working folder and computer chip.",
      instead: "<WindowFrame> in Desktop mode or the place view itself in Studio",
    },
  ],
  limits: { maxLabelChars: 60 },
  aliases: ["Studio/Pane header", "terminal pane", "split pane"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<TerminalPane title="tests" detail="~/matrix-os" leading={<SquareTerminal />} chip={<MachineChip name="This computer" icon={<Laptop />} status="done" />} focused zoomed={false} canSplit onSplitRight={right} onSplitDown={down} onZoom={zoom} onClose={close}><div ref={host} /></TerminalPane>',
} satisfies ComponentMeta;
