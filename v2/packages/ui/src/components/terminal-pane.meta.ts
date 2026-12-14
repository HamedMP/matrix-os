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
      why: "The header is built for a terminal: state mark, harness or shell mark, mono title and working folder.",
      instead: "<WindowFrame> in Desktop mode or the place view itself in Studio",
    },
  ],
  limits: { maxLabelChars: 60 },
  aliases: ["Studio/Pane header", "terminal pane", "split pane"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<TerminalPane title="tests" detail="~/matrix-os" state={<StateMark status="idle" />} leading={<Terminal />} focused zoomed={false} canSplit onSplitRight={right} onSplitDown={down} onZoom={zoom} onClose={close} onRename={rename}><div ref={host} /></TerminalPane>',
} satisfies ComponentMeta;
